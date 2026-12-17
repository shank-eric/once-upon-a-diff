/*
 * The card keeper (ADR-29, branch B): turns what a board build learned (learned.ts) into stored cards. It writes the card for a PR, a
 * story, a branch a session is on, or a build in flight, with the facts the build found; the board then reads those cards (agents,
 * sessions and works join them by id), and listed cards (a backlog card) are only given the facts they lack, never a worktree. A card's
 * story is recorded where a story is told, never moved here. A work whose PR story recorded a card is written to that card (open: it gets
 * the facts; landed: left alone), never to one found by PR or branch, and no other card is made for it. A failure never reaches the board.
 *
 * How it stays cheap and quiet (`apply` runs on every board build, about every 2 s while a page polls):
 *   - it reads the cards once, lock-free, and takes the backlog lock (inside `ensureCard`) only for a card that lacks a fact the
 *     build has; an unchanged build writes nothing and takes no lock (the lock is synchronous: a waiter blocks the bridge);
 *   - a fact a card already has is never rewritten (`ensureCard` fills only what is missing), so "holds" means the card has SOME value
 *     where the build has one, not the same value;
 *   - at most MAX_WRITES attempts a build, the rest wait for the next; a card whose write failed is left alone for RETRY_MS, and each
 *     such failure is logged once;
 *   - new work on a branch whose card is another PR's, or a PR seen merged or closed, is a new card: the old card (nothing lands or
 *     closes a stored card until a later branch) is passed over, not joined.
 */
import { prKey } from '@once-upon-a-diff/terms/ids';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { ensureCard, findCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { EnsureInput } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LearnedCard, LearnedCards } from './learned.ts';
import { checkedCard, factsOf, hasCardFor, recordedOf, retryKeyOf } from './learned-facts.ts';
import { doubledTwin, mayDropTwin } from './twin-drop.ts';
import { isClosed, isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { cardOnlyInvariantProblems } from '@once-upon-a-diff/state/queues/backlog/invariants';

/** Writes one build may attempt: after a restart every live work is new, and they are spread over the next builds. */
export const MAX_WRITES = 40;
/** How long a card whose write failed is left alone. */
export const RETRY_MS = 5 * 60 * 1000;

const hasWhereWanted = (wanted: unknown, have: unknown): boolean => !wanted || !!have;

interface BuildState {
  items: BacklogItem[];
  writes: number;
}

export class CardKeeper {
  private home: string;
  private store: BacklogStore;
  private log: (line: string) => void;
  /** PRs seen merged or closed (`repo#number`), kept for as long as this bridge runs */
  private ended = new Set<string>();
  /** PRs GitHub said were open in the build being applied */
  private open = new Set<string>();
  /** the cards whose write failed, until when to leave them alone */
  private failed = new Map<string, number>();
  /** the invariant problems last logged, so a standing one is logged once and a new one is logged when it appears */
  private reported = new Set<string>();

  constructor(home: string, log: (line: string) => void) {
    this.home = home;
    this.store = new BacklogStore(home);
    this.log = log;
  }

  /**
   * Whether this card is another work's: one PR's card on a branch now carrying another PR, a PR that was seen to end, or (work
   * that has no PR of its own) a PR this build did not see open. The last one is what a restart leaves: `ended` is lost with it, and a
   * reused branch name must not join the old PR's card.
   */
  private passedOver(item: BacklogItem, learned: LearnedCard): boolean {
    if (!item.pr) {
      return false;
    }
    if (learned.pr) {
      return item.pr !== learned.pr;
    }
    const key = prKey(item.repo ?? learned.repo, item.pr);
    if (this.ended.has(key)) {
      return true;
    }
    if (learned.asked) {
      return item.pr !== learned.asked;
    }
    return !this.open.has(key);
  }

  /** Whether the card already has a value for every fact the build has (a fact it has is not replaced, so it is not a reason to write). */
  private holds(item: BacklogItem, learned: LearnedCard): boolean {
    return (
      hasWhereWanted(learned.repo, item.repo) &&
      hasWhereWanted(learned.branch, item.branch) &&
      // a listed card is a person's: the checkout of the work is not written onto it (an old claim row's is, and its readers lean on that)
      (hasWhereWanted(learned.worktree, item.worktree) || isListed(item)) &&
      hasWhereWanted(learned.pr, item.pr) &&
      hasWhereWanted(learned.story, item.story) &&
      hasWhereWanted(learned.session, item.session)
    );
  }

  /**
   * The card `ensureCard` is to write to, as an `id` it takes as given: the one found, or a new one when the only match is a card
   * passed over (ensureCard would find that one first); nothing when no card matches, so ensureCard finds and adds under the lock.
   */
  private target(
    found: BacklogItem | undefined,
    items: BacklogItem[],
    facts: Omit<EnsureInput, 'title'>,
  ): { id?: string } {
    if (found) {
      return { id: found.id };
    }
    return findCard(items, facts) ? { id: newId('bl') } : {};
  }

  /** Stamps the time a merge with no merge time was first seen on each card named, once (the card keeps the first). */
  private noticeMerges(ids: string[], items: BacklogItem[], nowMs: number): void {
    const stamp = new Date(nowMs).toISOString();
    for (const id of ids) {
      const item = items.find((one) => one.id === id);
      if (!item || item.merge_noticed_at || (this.failed.get(id) ?? 0) > nowMs) {
        continue;
      }
      try {
        this.store.link(id, { mergeNoticedAt: stamp, by: 'keeper' });
      } catch (err) {
        this.failed.set(id, nowMs + RETRY_MS);
        this.log(`card keeper: ${id}: ${(err as Error).message}`);
      }
    }
  }

  /** Logs each cross-card invariant (state's invariants.ts) the cards break that it has not logged yet; reports, never changes a card. */
  private checkInvariants(items: BacklogItem[]): void {
    const problems = cardOnlyInvariantProblems(items);
    for (const problem of problems.filter((one) => !this.reported.has(one))) {
      this.log(`card keeper: ${problem}`);
    }
    this.reported = new Set(problems);
  }

  /** Writes what `learned` has that the stored cards lack. Never throws. */
  apply(learned: LearnedCards, nowMs: number = Date.now()): void {
    try {
      for (const ended of learned.ended) {
        this.ended.add(prKey(ended.repo, ended.number));
      }
      this.open = new Set(learned.open.map((one) => prKey(one.repo, one.number)));
      const build: BuildState = { items: this.store.items(), writes: 0 };
      this.noticeMerges(learned.mergeNoticed ?? [], build.items, nowMs);
      for (const raw of learned.cards) {
        if (build.writes >= MAX_WRITES) {
          break;
        }
        this.applyCard(raw, build, nowMs);
      }
      this.checkInvariants(build.items);
    } catch (err) {
      this.log(`card keeper: ${(err as Error).message}`);
    }
  }

  private applyCard(raw: LearnedCard, build: BuildState, nowMs: number): void {
    const card = checkedCard(raw);
    if (!card || (this.failed.get(retryKeyOf(card)) ?? 0) > nowMs) {
      return;
    }
    const recorded = recordedOf(build.items, card);
    if (recorded && isClosed(recorded)) {
      return;
    }
    if (!this.twinCleared(build, recorded, card)) {
      return;
    }
    const found = recorded ?? this.foundByFacts(build.items, card);
    if (found ? this.holds(found, card) : hasCardFor(build.items, card)) {
      return;
    }
    build.writes++;
    this.write(build, card, found, nowMs);
  }

  private foundByFacts(items: BacklogItem[], card: LearnedCard): BacklogItem | undefined {
    return findCard(
      items.filter((item) => !this.passedOver(item, card)),
      factsOf(card),
    );
  }

  private write(
    build: BuildState,
    card: LearnedCard,
    found: BacklogItem | undefined,
    nowMs: number,
  ): void {
    const facts = factsOf(card);
    try {
      ensureCard(this.store, {
        ...facts,
        title: card.title,
        by: 'keeper',
        worktree: found && isListed(found) ? null : card.worktree,
        keepListedClear: true,
        ...this.target(found, build.items, facts),
      } as EnsureInput);
      build.items = this.store.items();
    } catch (err) {
      this.failed.set(retryKeyOf(card), nowMs + RETRY_MS);
      this.log(`card keeper: ${card.repo}@${card.branch}: ${(err as Error).message}`);
    }
  }

  /** False when the card's doubled twin may not be dropped yet: the card waits. */
  private twinCleared(
    build: BuildState,
    recorded: BacklogItem | undefined,
    card: LearnedCard,
  ): boolean {
    const twin = doubledTwin(build.items, recorded, card);
    if (twin && !mayDropTwin(this.home, twin, card)) {
      return false;
    }
    if (twin) {
      this.store.drop(twin.id, 'keeper:doubled');
      build.items = this.store.items();
    }
    return true;
  }
}

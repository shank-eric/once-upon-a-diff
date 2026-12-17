import { prKey } from '@once-upon-a-diff/terms/ids';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { findCard, isRecordedCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { whyReviewed, type PrFacts } from '../github-checks.ts';
import { markStoryDone, markStoryReviewed, storyHasState } from '../story-lists.ts';
import type { InboxStory } from '@once-upon-a-diff/contracts/types';
import { isClosed, isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { Check } from './state.ts';
import { RequestedPrs } from './requested-prs.ts';

export class PrChecks extends RequestedPrs {
  /**
   * The PR's check for this window: asked now unless it was asked lately or the last ask is still out (queued behind the
   * slow gate counts: a second ask behind it would drop its answer), and kept whole so every caller sees the same answer.
   */
  protected ask(repo: string, number: number, now: number) {
    const key = prKey(repo, number);
    const last = this.checked.get(key);
    if (last && (last.pending || now - last.at < this.waitFor(key))) {
      return last;
    }
    const entry: Check = {
      at: now,
      facts: Promise.resolve(null),
      applied: new Set<string>(),
      pending: true,
    };
    entry.facts = this.check(repo, number)
      .then((facts) => {
        // a refresh replaces the entry: an older answer finishing later must not overwrite what the newer one found
        if (facts.info && this.checked.get(key) === entry) {
          this.known.set(key, { at: now, info: facts.info });
          this.kept.prs[key] = { at: now, info: facts.info };
          this.save(now);
        }
        if (this.checked.get(key) === entry) {
          this.failures.delete(key);
        }
        return facts;
      })
      .catch((error) => {
        if (this.checked.get(key) === entry) {
          this.failed(key, error);
        }
        return null;
      })
      .finally(() => {
        entry.pending = false;
      });
    this.checked.set(key, entry);
    this.track(entry.facts);
    return entry;
  }

  protected track(job: Promise<unknown>): void {
    const tracked = job.then(
      () => undefined,
      () => undefined,
    );
    const done = tracked.finally(() => this.running.delete(done));
    this.running.add(done);
  }

  /**
   * A finished story's stored non-listed card lands at the PR's `merged_at`, or, when the PR closed unmerged with its branch
   * deleted (`closedAt` given), is dropped at its `closed_at` (a held card stays). A listed card is MergeLander's (one writer
   * per card). A failure is swallowed: merged.json is written after it.
   */
  protected settleStoredCard(
    story: { repo: string; number: number; id: string; card?: string },
    ended: { mergedAt: string | null } | { closedAt: string | null },
  ) {
    if (!this.home) {
      return;
    }
    try {
      const store = new BacklogStore(this.home);
      const items = store.items();
      const card =
        items.find(
          (item) =>
            !isClosed(item) &&
            isRecordedCard(item, { repo: story.repo, number: story.number, recorded: story.card }),
        ) ??
        findCard(items, { source: 'story', repo: story.repo, pr: story.number, story: story.id });
      if (!card || isListed(card)) {
        return;
      }
      if ('mergedAt' in ended) {
        store.done(card.id, { mergedAt: ended.mergedAt, by: 'merged-pr' });
      } else if (!isClosed(card)) {
        store.drop(card.id, 'closed-pr', ended.closedAt);
      }
    } catch {
      // a card that cannot be settled here is settled by the next writer; the inbox drop does not wait for it
    }
  }

  /** Starts a check for each story's PR that wasn't asked about lately, and applies what it found to every listed story of that PR. Doesn't wait. */
  kick(list: InboxStory[], now: number): void {
    for (const story of list) {
      const entry = this.ask(story.repo, story.number, now);
      if (entry.applied.has(story.id)) {
        continue;
      }
      entry.applied.add(story.id);
      this.track(
        entry.facts.then((facts) => {
          if (facts) {
            this.applyFacts(story, facts);
          }
        }),
      );
    }
  }

  private applyFacts(story: InboxStory, facts: PrFacts): void {
    if (facts.merged || facts.abandoned) {
      this.dropEnded(story, facts);
      return;
    }
    const why = whyReviewed(facts, story.built_at);
    if (why && !storyHasState(this.stories, story.id)) {
      // a story marked or unmarked by hand, even while GitHub was answering, is left as it is
      markStoryReviewed(this.stories, story.id, { reason: why });
      this.onWrite?.();
    }
  }

  private dropEnded(story: InboxStory, facts: PrFacts): void {
    this.settleStoredCard(
      story,
      facts.merged
        ? { mergedAt: facts.info?.merged_at ?? null }
        : { closedAt: facts.closed_at ?? null },
    );
    markStoryDone(
      this.stories,
      story.id,
      facts.merged ? 'merged' : 'closed, branch deleted',
      facts.info?.merged_at ?? null,
    );
    this.onWrite?.();
  }
}

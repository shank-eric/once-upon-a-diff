/**
 * The one place a card is found or made (ADR-29). Whatever first learns of some work (an agent starting, a session, a PR, a story)
 * asks here: a card already on that work gets what it lacked (`link`), and none means one `add`. The find and the write are one
 * step under the backlog file's lock, so two writers racing (a CLI start and the bridge) make one card. Gh and git answers are the
 * caller's to ask and pass in: this reads only the stored cards.
 */
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { type BacklogStore, type AddInput } from './index.ts';
import type { BacklogItem, CardSource } from './types.ts';
import { attachedTo, isClosed, isDropped, isLanded, isListed } from './cards/state.ts';

export interface EnsureInput extends AddInput {
  source: CardSource;
  /**
   * With an `id` that no card has: an open card already on this repo and branch is the card (`joined`), and the id is unused.
   * Work and its card are one card, so an agent starting on a branch whose card is still open joins it.
   */
  joinBranch?: boolean;
  /** the card keeper's: a worktree is never written onto a listed card, decided here under the lock (the keeper's own read may be stale) */
  keepListedClear?: boolean;
}

/** A card the work can still be on: not dropped, not landed. */
const open = (item: BacklogItem): boolean => !isClosed(item);

/** Which of two open cards on one branch is the work's: one with a story or PR, then a listed (backlog) one, then the oldest. */
const rank = (item: BacklogItem): number =>
  (item.story || item.pr ? 2 : 0) + (item.source === 'backlog' ? 1 : 0);

/** Every open card on this repo and branch (none for a branch that is not a feature branch), in store order. */
export function cardsOnBranch(
  items: BacklogItem[],
  repo: string | null | undefined,
  branch: string | null | undefined,
): BacklogItem[] {
  if (!isFeatureBranch(branch)) {
    return [];
  }
  return items
    .filter(open)
    .filter((item) => item.branch === branch && (repo ? sameRepo(item.repo, repo) : !item.repo));
}

/** The card these facts are about, or undefined: by explicit id, then repo and PR number, then repo and branch, then (for a session's card) the session. */
export function findCard(
  items: BacklogItem[],
  input: Omit<EnsureInput, 'title'>,
): BacklogItem | undefined {
  if (input.id) {
    return items.find((item) => item.id === input.id);
  }
  const live = items.filter(open);
  const sameWork = (item: BacklogItem) =>
    input.repo ? sameRepo(item.repo, input.repo) : !item.repo;
  return (
    (input.pr ? live.find((item) => item.pr === input.pr && sameWork(item)) : undefined) ??
    cardsOnBranch(items, input.repo, input.branch).reduce<BacklogItem | undefined>(
      (best, item) => (!best || rank(item) > rank(best) ? item : best),
      undefined,
    ) ??
    // a session that moved to another feature branch is on other work: its card on the old branch stays there
    (input.source === 'session' && input.session
      ? live.find(
          (item) =>
            item.source === 'session' &&
            item.session === input.session &&
            (!isFeatureBranch(input.branch) || !item.branch || item.branch === input.branch),
        )
      : undefined)
  );
}

/** The facts a found card lacks, from the input: a fact it has is left out (null), and a branch only when it is a feature branch. */
function missingFacts(
  found: BacklogItem,
  input: EnsureInput,
  { keepListedClear }: { keepListedClear?: boolean },
) {
  return {
    repo: found.repo ? null : input.repo,
    branch: found.branch || !isFeatureBranch(input.branch) ? null : input.branch,
    worktree: found.worktree || (keepListedClear && isListed(found)) ? null : input.worktree,
    pr: found.pr ? null : input.pr,
    story: found.story ? null : input.story,
    session: found.session ? null : input.session,
    by: input.by,
  };
}

/** The card for this work found, and whether it was found by joining the branch (an id given for a card that is not there yet). */
function foundCard(store: BacklogStore, input: EnsureInput) {
  const found = findCard(store.items(), input);
  const joined = !found && !!input.id && !!input.joinBranch && isFeatureBranch(input.branch);
  return {
    found: joined ? findCard(store.items(), { ...input, id: undefined }) : found,
    joined,
  };
}

/**
 * The stored card a piece of work is on (ADR-29), from recorded facts only: the card its PR story recorded (`recorded`, which decides over
 * every lookup below; a landed one only while no open card holds the PR), then its PR number (an open card, else a landed one: a newer open card on a reused branch is not a landed PR's),
 * then on open cards its story, its session and the repo and branch its own `attach` recorded, then its story on a landed card. No other branch name decides it (a reused name is a new card): the card keeper
 * links a card to its PR, story and session once, where it first learns the work. A session step takes only an open card of the
 * repo with no other PR whose branch is empty or the work's (a session that moved on keeps its id on its earlier card); a dropped
 * card never is the work's.
 */
export function findWorkCard(
  items: BacklogItem[],
  work: {
    repo: string | null;
    number: number | null;
    story?: string | null;
    /** the card the work's PR story recorded (`meta.card`) */
    recorded?: string | null;
    session?: string | null;
    branch?: string | null;
  },
): BacklogItem | undefined {
  const mine = items.filter((item) => !isDropped(item));
  const live = mine.filter(open);
  const byPr = (item: BacklogItem) => item.pr === work.number && inRepo(item.repo, work.repo);
  const byStory = (item: BacklogItem) => item.story === work.story;
  const steps: (() => BacklogItem | undefined)[] = [
    () => recordedCard(mine, work),
    () => (work.number ? (live.find(byPr) ?? mine.find(byPr)) : undefined),
    () => (work.story ? live.find(byStory) : undefined),
    () => (work.session ? live.find((item) => onSession(item, work)) : undefined),
    () => (work.branch ? live.find((item) => attachedHere(item, work)) : undefined),
    () => (work.story ? mine.find(byStory) : undefined),
  ];
  return steps.reduce<BacklogItem | undefined>((found, step) => found ?? step(), undefined);
}

type WorkFacts = Parameters<typeof findWorkCard>[1];

const inRepo = (repo: string | null, wanted: string | null) =>
  wanted ? sameRepo(repo, wanted) : !repo;

/** A card that holds another PR than the work's. */
const ofAnotherPr = (item: BacklogItem, work: WorkFacts) =>
  !!work.number && !!item.pr && item.pr !== work.number;

/** The card is the one the work's PR story recorded, and it is of the work's repo and holds no other PR (a stale record is none). */
export const isRecordedCard = (item: BacklogItem, work: WorkFacts): boolean =>
  !!work.recorded &&
  item.id === work.recorded &&
  !isDropped(item) &&
  (!item.repo || inRepo(item.repo, work.repo)) &&
  !ofAnotherPr(item, work);

/** The card the work's PR story recorded: an open one, else a landed one only when no open card holds the work's PR. */
export function recordedCard(items: BacklogItem[], work: WorkFacts): BacklogItem | undefined {
  const named = items.filter((item) => isRecordedCard(item, work));
  const holdsPr = (item: BacklogItem) =>
    !isClosed(item) && !!work.number && item.pr === work.number && inRepo(item.repo, work.repo);
  return named.find((item) => !isClosed(item)) ?? (items.some(holdsPr) ? undefined : named[0]);
}

/** The other open card (not `card`) that holds the work's PR. */
export const otherOpenHolder = (
  items: BacklogItem[],
  card: BacklogItem,
  work: Pick<WorkFacts, 'repo'> & { pr?: number | null },
): BacklogItem | undefined =>
  work.pr
    ? items.find(
        (item) =>
          item.id !== card.id &&
          !isClosed(item) &&
          item.pr === work.pr &&
          inRepo(item.repo, work.repo),
      )
    : undefined;

/** The work's session is the card's: the card is of the work's repo, holds no other PR, and has no branch or the work's. */
const onSession = (item: BacklogItem, work: WorkFacts) =>
  item.session === work.session &&
  inRepo(item.repo, work.repo) &&
  !ofAnotherPr(item, work) &&
  (!item.branch || item.branch === work.branch);

/** The card's own `attach` names the work's repo and branch, and the card holds no other PR. */
function attachedHere(item: BacklogItem, work: WorkFacts): boolean {
  const attached = attachedTo(item);
  return (
    !!attached &&
    attached.branch === work.branch &&
    inRepo(attached.repo, work.repo) &&
    !ofAnotherPr(item, work)
  );
}

/** The landed card recorded on this repo and branch (a dropped card never counts; none for a branch that is not a feature branch): the writer's lookup, for a run that finished before its card landed. */
export function landedCardOn(
  items: BacklogItem[],
  repo: string | null | undefined,
  branch: string | null | undefined,
): BacklogItem | undefined {
  return isFeatureBranch(branch)
    ? items.find(
        (item) =>
          isLanded(item) &&
          !isDropped(item) &&
          item.branch === branch &&
          (repo ? sameRepo(item.repo, repo) : !item.repo),
      )
    : undefined;
}

/**
 * The card for this work: the one found (given the facts it lacked) or a new one. `made` says which. A branch that is not a
 * feature branch is not stored on a new card either (it would join every card on main).
 */
export function ensureCard(
  store: BacklogStore,
  { keepListedClear, ...input }: EnsureInput,
): { item: BacklogItem; made: boolean; joined: boolean } {
  return withLock(store.file, () => {
    const { found, joined } = foundCard(store, input);
    if (found) {
      return {
        item: store.link(found.id, missingFacts(found, input, { keepListedClear })),
        made: false,
        joined,
      };
    }
    return {
      item: store.add({ ...input, branch: isFeatureBranch(input.branch) ? input.branch : null }),
      made: true,
      joined: false,
    };
  });
}

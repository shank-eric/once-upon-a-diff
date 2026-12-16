/**
 * The units of work: every built PR story, the PRs merged in the last day, the PRs GitHub waits on you for, the PRs a
 * session has claimed a build for, and the local stories (a branch's story before any PR). A work becomes a card in
 * cards.ts; a session on its branch joins it in sessions.ts.
 */
import { branchKey, branchWorkKey, prWorkKey, storyWorkKey } from '@once-upon-a-diff/terms/ids';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import type { BranchPr } from '@once-upon-a-diff/core/features/review/github-checks';
import {
  type LocalEntry,
  localEntries,
  mergedStories,
  prStories,
} from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxLocalStory, InboxStory, PrInfo } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { findWorkCard, recordedCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { isForeignOpenPr, localWaitsOnReview } from '../columns.ts';
import type { PrWatcher } from './pr-watcher.ts';
import type { BuildContext, Work } from './types.ts';
import {
  isClosed,
  isDropped,
  isSomeday,
  isLanded,
  isListed,
  isShippedPast,
  isShippedWithin,
  shippedAt,
} from '@once-upon-a-diff/state/queues/backlog/card-state';
import { isShipped, shippedAtMs } from '@once-upon-a-diff/terms/shipped';

/** Adds a work to the map, with no session and no local story yet. */
export function startWork(works: Map<string, Work>, work: Omit<Work, 'sessions' | 'local'>): void {
  works.set(work.key, { ...work, local: null, sessions: [] });
}

/** The branch a work is on: its own, else the one GitHub says its PR is from, else the one its stored card recorded. */
export const branchOfWork = (review: PrWatcher, work: Work): string | null | undefined =>
  work.branch ??
  (work.repo && work.number ? review.info(work.repo, work.number)?.branch : null) ??
  work.recordedBranch;

/**
 * Puts each work on its stored card (`Work.card`) from the facts the card recorded: its PR, story, session and attach (`findWorkCard`).
 * Every later join goes by the id. A work already on a card keeps it, so a second call (after the sessions made works of their own)
 * adds only the new ones.
 */
export function assignCards(
  works: Map<string, Work>,
  stored: BacklogItem[],
  review: PrWatcher,
): void {
  for (const work of works.values()) {
    if (work.card || !work.repo) {
      continue;
    }
    const found = findWorkCard(stored, {
      repo: work.repo,
      number: work.number,
      story: work.story?.id ?? work.local?.id,
      recorded: recordedOf(work),
      session: work.sessions[0]?.card.id,
      branch: branchOfWork(review, work),
    });
    if (found) {
      work.card = found.id;
    }
  }
}

export interface CollectedWorks {
  works: Map<string, Work>;
  /** the PR stories that were read, for the columns' story facts */
  stories: InboxStory[];
  /** every local story, newest first */
  localStoryList: InboxLocalStory[];
  /** the newest local story's checkout for each repo and branch, for a PR card's commits-ahead count */
  localCheckouts: Map<string, { story: string; checkout: string }>;
  /** each local story's told head (the commit its chapters were told over), for a Ready card whose branch moves past it */
  toldHeads: Map<string, string>;
}

/** A work that is only a branch's local story: no PR, no PR story, not merged, on a repo and branch. */
export type BranchWithLocalStory = Work & { local: InboxLocalStory; repo: string; branch: string };

export function isBranchWithLocalStory(work: Work): work is BranchWithLocalStory {
  return !!work.local && !work.number && !work.story && !work.mergedAt && hasRepoAndBranch(work);
}

/**
 * A local story that neither waits on review (`localWaitsOnReview`: a check marked it done, a hand mark counts for nothing)
 * nor is approved: resolved, so GitHub is not asked about its branch. `pr` is the PR already known for the branch, if any.
 */
export function isResolved(local: InboxLocalStory, pr: PrInfo | null = null): boolean {
  return !local.approved_at && !localWaitsOnReview(local, pr);
}

/** The PR GitHub's cache already holds for a branch's work (its `branchPr` answer, then that PR's info), or null. */
function knownBranchPr(review: PrWatcher, work: BranchWithLocalStory): PrInfo | null {
  const found = review.branchPr(work.repo, work.branch);
  return found ? review.info(work.repo, found.number) : null;
}

/**
 * A branch's card with an unresolved local story (approved, or not yet reviewed) and no PR yet takes the PR GitHub says
 * the branch has, whether or not a session is on the branch (sessions.ts does the same for a session's). Without this a
 * squash-merged branch has no PR on its card and an approved story would sit in Ready to ship. An open PR is taken as it
 * is. A merged one only when its last commit is the story's head or its approved head, or one of those is among its
 * commits (GitHub may have added one after the approval), so a branch that went on after an older PR merged keeps its card. A PR that already has a work of its own (one of yours from GitHub's list, before GitHub has
 * said which branch it is from) is not doubled: an open one takes the local story (whatever mark that work carries), and the branch's card goes. A resolved
 * story is not asked about. A story whose card is closed takes none: the branch's PR is a later card's.
 */
function linkBranchWorks(
  works: Map<string, Work>,
  review: PrWatcher,
  { checkouts, headsOf, nowMs, closedCards }: BranchLinkFacts,
): void {
  for (const work of [...works.values()]) {
    if (
      !isBranchWithLocalStory(work) ||
      closedCards.has(work.card ?? '') ||
      isResolved(work.local, knownBranchPr(review, work))
    ) {
      continue;
    }
    const checkout = checkouts.get(branchKey(work.repo, work.branch));
    if (!checkout) {
      continue;
    }
    const heads = headsOf.get(work.local.id) ?? [];
    review.kickBranch(work.repo, work.branch, checkout.checkout, nowMs, heads);
    const found = review.branchPr(work.repo, work.branch);
    if (found) {
      linkBranchWork(works, work, found, heads);
    }
  }
}

interface BranchLinkFacts {
  checkouts: CollectedWorks['localCheckouts'];
  headsOf: Map<string, string[]>;
  nowMs: number;
  closedCards: Set<string>;
}

/** Gives a branch's work the PR GitHub says the branch has (see linkBranchWorks). */
function linkBranchWork(
  works: Map<string, Work>,
  work: BranchWithLocalStory,
  found: BranchPr,
  heads: string[],
): void {
  const there = works.get(prWorkKey(work.repo, found.number));
  if (there) {
    // The PR already has a work of its own (one of yours, from GitHub's list, before GitHub has said which branch it is
    // from): the branch's card goes instead of staying as a second card with no PR in Ready to ship, and the local story
    // goes on the PR's work unless that has a story of its own.
    if (found.state === 'open') {
      if (!there.story && !there.local) {
        there.local = work.local;
      }
      there.branch = there.branch ?? work.branch;
      works.delete(work.key);
    }
    return;
  }
  if (isShipped({ pr: found })) {
    // the story's own commit is the PR's last, or among its commits when GitHub added one after the approval
    const ours =
      (!!found.head_oid && heads.includes(found.head_oid)) ||
      !!found.shipped?.some((head) => heads.includes(head));
    if (!ours) {
      return;
    }
    work.mergedAt = found.merged_at;
  }
  work.number = found.number;
}

type Start = (work: Omit<Work, 'sessions' | 'local'>) => void;

/** A PR GitHub is waiting on your review for, or a PR a session has claimed a build, rebuild or fix for, is a unit of work too. */
function startRequestedWorks(ctx: BuildContext, works: Map<string, Work>, start: Start): void {
  const { nowMs, builds } = ctx;
  const review = ctx.facts.review;
  const bare = { branch: null, story: null, mergedAt: null, title: null, built: false };
  // PRs GitHub is waiting on your review for, and your own open ones, are units of work too, with or without a story
  review.kickRequested(nowMs);
  for (const request of review.requested()) {
    const key = prWorkKey(request.repo, request.number);
    if (!works.has(key)) {
      start({ key, repo: request.repo, number: request.number, ...bare });
    }
  }
  // a PR a session has claimed a build, rebuild or fix for is a unit of work even with no story yet
  for (const build of builds.pending()) {
    const key = build.repo && build.number ? prWorkKey(build.repo, build.number) : null;
    if (
      key &&
      build.repo &&
      build.number &&
      !works.has(key) &&
      builds.stateOf(build, nowMs) === 'building'
    ) {
      start({ key, repo: build.repo, number: build.number, ...bare });
    }
  }
}

/** The newest local story's checkout for each repo and branch. */
function checkoutsOf(entries: LocalEntry[]): CollectedWorks['localCheckouts'] {
  const checkouts: CollectedWorks['localCheckouts'] = new Map();
  for (const entry of entries) {
    const { repo, branch } = entry.story;
    if (repo && branch && entry.repo_path) {
      const key = branchKey(repo, branch);
      if (!checkouts.has(key)) {
        checkouts.set(key, { story: entry.story.id, checkout: entry.repo_path });
      }
    }
  }
  return checkouts;
}

/** A work of its own for a local story that has no branch to share, shown while it waits for review (workCard drops it after). `card` is the story's recorded card, when it has one. */
function startStoryWork(
  works: Map<string, Work>,
  start: Start,
  local: InboxLocalStory,
  card?: BacklogItem,
): void {
  // a story of commits on a default branch, or of a commit range with no branch (one commit each, say): no
  // branch to share, so a card of its own
  const key = storyWorkKey(local.id);
  start({
    key,
    repo: local.repo,
    number: null,
    branch: null,
    story: null,
    mergedAt: null,
    title: local.title,
    built: true,
    card: card?.id,
  });
  (works.get(key) as Work).local = local;
}

/** The works on a local story's repo and branch. */
function worksOnBranch(
  works: Map<string, Work>,
  review: PrWatcher,
  local: InboxLocalStory,
): Work[] {
  return [...works.values()].filter(
    (work) =>
      work.repo &&
      local.repo &&
      sameRepo(work.repo, local.repo) &&
      branchOfWork(review, work) === local.branch,
  );
}

/** The card a work's PR story recorded (a merged work's story too). */
export const recordedOf = (work: Work): string | undefined => work.story?.card ?? work.mergedCard;

/** The stored card the work lands on by its record: a record on a dropped card, another repo's or one holding another PR is none. */
const landedOnRecord = (work: Work, stored: BacklogItem[]): BacklogItem | undefined =>
  recordedCard(stored, { repo: work.repo, number: work.number, recorded: recordedOf(work) });

/** The work's PR story (not merged) is the card's: it recorded no card the work lands on, or recorded this one. */
const prStoryStandsFor = (work: Work, card: BacklogItem, stored: BacklogItem[]): boolean =>
  !!work.story && !work.mergedAt && (landedOnRecord(work, stored) ?? card).id === card.id;

const isCardsOwnPr = (work: Work, card: BacklogItem): boolean =>
  !!card.pr && work.number === card.pr;

/** The card's story needs no work of its own when the work holds a story that is the card's or is the card's own PR. */
const alreadyShowsCard = (work: Work, card: BacklogItem, stored: BacklogItem[]): boolean =>
  prStoryStandsFor(work, card, stored) || isCardsOwnPr(work, card);

/**
 * A story its card holds goes on a work on its branch that has no story yet, else on a work of its own. A PR story on the branch, or the
 * card's own PR work, already holds the card's story; a branch reused by a landed and an open card has a work for each story.
 */
function placeBranchStory(
  works: Map<string, Work>,
  review: PrWatcher,
  start: Start,
  { local, card, stored }: { local: InboxLocalStory; card: BacklogItem; stored: BacklogItem[] },
): void {
  const repo = local.repo as string;
  const here = worksOnBranch(works, review, local);
  const free = here.find((work) => !work.story && !work.local && !work.mergedAt);
  if (free) {
    free.local = local;
    if (!free.number) {
      free.card = card.id;
    }
    return;
  }
  if (here.some((work) => alreadyShowsCard(work, card, stored))) {
    return;
  }
  const branchKeyed = branchWorkKey(repo, local.branch as string);
  const key = works.has(branchKeyed) ? storyWorkKey(local.id) : branchKeyed;
  start({
    key,
    repo,
    number: null,
    branch: local.branch,
    story: null,
    mergedAt: null,
    title: local.title,
    built: true,
    card: card.id,
  });
  (works.get(key) as Work).local = local;
}

/** A story its card holds: the card is not dropped or set aside for someday, and its story slot names this story. */
const isHeldByCard = (card: BacklogItem | undefined, local: InboxLocalStory): card is BacklogItem =>
  !!card && !isDropped(card) && !isSomeday(card) && card.story === local.id;

/** Whether a stored card of any state (dropped and landed included) names the story in its slot: it was judged with that card. */
const namedBySlot = (stored: BacklogItem[], local: InboxLocalStory): boolean =>
  stored.some((card) => card.story === local.id && sameRepo(card.repo, local.repo));

/** The stored card a story is held by: its recorded one, else (a story with none) the open card whose story slot names it. */
const cardOfStory = (stored: BacklogItem[], local: InboxLocalStory): BacklogItem | undefined =>
  stored.find((one) => one.id === local.card) ??
  (local.card
    ? undefined
    : stored.find(
        (one) => !isClosed(one) && one.story === local.id && sameRepo(one.repo, local.repo),
      ));

/** A story with no recorded card stands alone only while nobody has judged it (told in the last STORY_DAYS, which the story list enforces) and no stored card's slot names it. */
const standsAlone = ({ story, ever_approved }: LocalEntry, stored: BacklogItem[]): boolean =>
  !story.card &&
  !story.reviewed_at &&
  !story.approved_at &&
  !ever_approved &&
  !namedBySlot(stored, story);

/**
 * Local stories (a branch's story before any PR) go where the story's recorded card says (`meta.card`), never by a time or a
 * branch: on its card's work only when that card's story slot names it. A story with no recorded card is a work of its own.
 */
function placeLocalStories(
  works: Map<string, Work>,
  review: PrWatcher,
  start: Start,
  { entries, stored }: { entries: LocalEntry[]; stored: BacklogItem[] },
): void {
  const held: { local: InboxLocalStory; card: BacklogItem }[] = [];
  for (const entry of entries) {
    const { story: local } = entry;
    const card = cardOfStory(stored, local);
    if (local.repo && standsAlone(entry, stored)) {
      startStoryWork(works, start, local);
    } else if (local.repo && isHeldByCard(card, local)) {
      held.push({ local, card });
    }
  }
  // an open card's story first: it takes a PR's work on the branch before a landed card's story does
  held.sort((one, other) => Number(isClosed(one.card)) - Number(isClosed(other.card)));
  for (const { local, card } of held) {
    if (isFeatureBranch(local.branch)) {
      placeBranchStory(works, review, start, { local, card, stored });
    } else {
      startStoryWork(works, start, local, card);
    }
  }
}

/** A work found for a card's PR (by number, or by the card's branch): the card's PR is not doubled. */
function workOfCard(
  review: PrWatcher,
  works: Map<string, Work>,
  card: BacklogItem & { repo: string },
): Work | undefined {
  return [...works.values()].find(
    (work) =>
      work.repo &&
      sameRepo(work.repo, card.repo) &&
      (work.number === card.pr || (!!card.branch && branchOfWork(review, work) === card.branch)),
  );
}

/**
 * A landed stored card is a merged work for `board_done_hours`, and the card's `landed_at` is when it merged (the merge time on a
 * work merged.json found is replaced by it). A PR that is no work and was not merged here is left to GitHub's lists.
 */
function startLandedCardWork(
  ctx: BuildContext,
  works: Map<string, Work>,
  start: Start,
  card: BacklogItem & { repo: string; pr: number },
): void {
  const landedMs = shippedAt(card, undefined, NaN) ?? NaN;
  const found = workOfCard(ctx.facts.review, works, card);
  if (found?.mergedAt) {
    // the earlier of the two times wins, as the fold does: a landing written later than the merge does not move it
    if (landedMs < shippedAtMs(found.mergedAt)) {
      found.mergedAt = card.landed_at;
    }
  } else if (!found && isShippedWithin(landedMs, ctx.nowMs, ctx.settings.doneHours)) {
    start({
      key: prWorkKey(card.repo, card.pr),
      repo: card.repo,
      number: card.pr,
      branch: card.branch,
      story: null,
      mergedAt: card.landed_at,
      title: card.title,
      built: true,
    });
  }
}

/** The work of an open stored card whose PR no story or GitHub list found: GitHub's cached answer wins over the card's. */
function startOpenCardWork(
  ctx: BuildContext,
  start: Start,
  card: BacklogItem & { repo: string; pr: number },
): void {
  const { nowMs } = ctx;
  const review = ctx.facts.review;
  // a renamed head shows its new branch, and a PR it says merged carries its merge time (so a long-merged one is not asked about again)
  const known = review.info(card.repo, card.pr);
  const mergedMs = shippedAtMs(known?.merged_at);
  const settled =
    known?.state === 'closed' ||
    (isShipped({ pr: known }) && isShippedPast(mergedMs, nowMs, ctx.settings.doneHours));
  if (!settled) {
    review.kickInfo(card.repo, card.pr, nowMs);
  }
  start({
    key: prWorkKey(card.repo, card.pr),
    repo: card.repo,
    number: card.pr,
    branch: known?.branch ?? card.branch,
    story: null,
    mergedAt: known && isShipped({ pr: known }) ? known.merged_at : null,
    title: card.title,
    built: false,
  });
}

/**
 * A branch's work found for a card (by its branch, no PR number yet) takes the card's linked PR when that is someone else's open
 * PR and the local story still waits on review: the story is not retired by the watcher's `pr` mark, and the card is Ready for
 * your review with it. Own, merged and approved ones are left as they were.
 */
function giveBranchWorkItsPr(
  ctx: BuildContext,
  work: Work,
  card: BacklogItem & { repo: string; pr: number },
): void {
  if (!isBranchWithLocalStory(work) || !sameRepo(work.repo, card.repo)) {
    return;
  }
  const review = ctx.facts.review;
  review.kickInfo(card.repo, card.pr, ctx.nowMs);
  const known = review.info(card.repo, card.pr);
  if (isForeignOpenPr(known) && localWaitsOnReview(work.local, known)) {
    work.number = card.pr;
  }
}

/**
 * A stored card that has a PR is a work too, once the others are in (asked from GitHub by number, as a card's PR is), whether or
 * not a story or GitHub's lists found it; GitHub's lists stay the discovery for a PR no card has. A card's story that is among
 * the local stories goes on the work when it has none (the story store is read by `card.story`).
 */
function startStoredWorks(
  ctx: BuildContext,
  works: Map<string, Work>,
  start: Start,
  stored: BacklogItem[],
  localStoryList: InboxLocalStory[],
): void {
  for (const card of stored) {
    if (isDropped(card) || !card.repo || !card.pr) {
      continue;
    }
    const placed = { ...card, repo: card.repo, pr: card.pr };
    if (isLanded(card)) {
      // a listed card lands through deploy or MergeLander and is drawn as a card, not as a PR's work
      if (!isListed(card)) {
        startLandedCardWork(ctx, works, start, placed);
      }
      continue;
    }
    // a PR GitHub's lists or a story already found, or a branch's work that has the PR's number or branch, is not doubled
    const there = workOfCard(ctx.facts.review, works, placed);
    if (there) {
      giveBranchWorkItsPr(ctx, there, placed);
    } else {
      startOpenCardWork(ctx, start, placed);
    }
    const work = there ?? (works.get(prWorkKey(placed.repo, placed.pr)) as Work);
    const told = card.story ? localStoryList.find((local) => local.id === card.story) : undefined;
    if (told && !work.story && !work.local && !work.mergedAt) {
      work.local = told;
    }
  }
}

/**
 * Each PR story in the list's order, standing for the one its PR shows: of two stories for one PR the one a card's slot names, else the
 * one that recorded its card, else the last in the list (the work of the last one started wins: `startWork` overwrites). The order of the works is the list's.
 */
function shownStories(stories: InboxStory[], stored: BacklogItem[]): InboxStory[] {
  const rank = (story: InboxStory) =>
    (stored.some((card) => card.story === story.id) ? 2 : 0) + (story.card ? 1 : 0);
  const shown = new Map<string, InboxStory>();
  for (const story of stories) {
    const key = prWorkKey(story.repo, story.number);
    const held = shown.get(key);
    if (!held || rank(story) >= rank(held)) {
      shown.set(key, story);
    }
  }
  return stories.map((story) => shown.get(prWorkKey(story.repo, story.number)) as InboxStory);
}

/** Reads the stories and the PR lists into works. Asks the GitHub watcher about what it reads (kick, kickRequested, kickLocal), in this order. */
export function collectWorks(ctx: BuildContext, stored: BacklogItem[] = []): CollectedWorks {
  const { nowMs } = ctx;
  const review = ctx.facts.review;
  // the units of work: every built PR story, and the PRs merged in the last day
  // listed once: each of the three readers below would list the story folders again
  const list = ctx.facts.stories.list();
  const stories = prStories(ctx.facts.stories, { now: nowMs, list });
  review.kick(stories, nowMs);
  const works = new Map<string, Work>();
  const start: Start = (work) =>
    startWork(works, {
      ...work,
      recordedBranch:
        work.repo && work.number
          ? findWorkCard(stored, { repo: work.repo, number: work.number })?.branch
          : null,
    });
  for (const story of shownStories(stories, stored)) {
    start({
      key: prWorkKey(story.repo, story.number),
      repo: story.repo,
      number: story.number,
      branch: story.branch,
      story,
      mergedAt: null,
      title: story.title,
      built: true,
    });
  }
  for (const merged of mergedStories(ctx.facts.stories, {
    hours: ctx.settings.doneHours,
    now: nowMs,
    list,
  })) {
    start({
      key: prWorkKey(merged.repo, merged.number),
      repo: merged.repo,
      number: merged.number,
      branch: merged.branch,
      story: null,
      mergedStory: merged.id,
      mergedCard: merged.card,
      mergedAt: merged.merged_at,
      title: merged.title,
      built: true,
    });
  }
  startRequestedWorks(ctx, works, start);
  const readEntries = localEntries(ctx.facts.stories, {
    now: nowMs,
    list,
    tips: ctx.facts.looks.tipOf,
    repoOf: ctx.facts.stories.repoOf,
  });
  // the GitHub watcher gets the entries as read: a remoteless story named for its card's repo is for placement only
  review.kickLocal(readEntries, nowMs);
  const localCheckouts = checkoutsOf(readEntries);
  const localStoryList = readEntries.map((entry) => entry.story);
  placeLocalStories(works, review, start, { entries: readEntries, stored });
  const headsOf = new Map(
    readEntries.map((entry) => [
      entry.story.id,
      [entry.head_oid, entry.approval?.head_oid].filter((oid): oid is string => !!oid),
    ]),
  );
  const closedCards = new Set(stored.filter(isClosed).map((card) => card.id));
  linkBranchWorks(works, review, { checkouts: localCheckouts, headsOf, nowMs, closedCards });
  startStoredWorks(ctx, works, start, stored, localStoryList);
  const toldHeads = new Map(
    readEntries.flatMap((entry) =>
      entry.told_head_oid ? [[entry.story.id, entry.told_head_oid] as const] : [],
    ),
  );
  assignCards(works, stored, review);
  return { works, stories, localStoryList, localCheckouts, toldHeads };
}

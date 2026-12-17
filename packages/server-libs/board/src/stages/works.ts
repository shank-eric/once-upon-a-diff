/**
 * The units of work: every built PR story, the PRs merged in the last day, the PRs GitHub waits on you for, the PRs a
 * session has claimed a build for, and the local stories (a branch's story before any PR). A work becomes a card in
 * cards.ts; a session on its branch joins it in place-sessions.ts.
 */
import { branchKey, prWorkKey } from '@once-upon-a-diff/terms/ids';
import {
  type LocalEntry,
  localEntries,
  mergedStories,
  prStories,
} from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxLocalStory, InboxStory } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { findWorkCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { PrWatcher } from './pr-watcher.ts';
import type { BuildContext, Work } from './types.ts';
import { linkBranchWorks } from './branch-works.ts';
import { placeLocalStories } from './local-story-works.ts';
import { startStoredWorks } from './stored-works.ts';
import { branchOfWork, recordedOf, startWork, type Start } from './work-basics.ts';

export {
  branchOfWork,
  isBranchWithLocalStory,
  isResolved,
  recordedOf,
  startWork,
} from './work-basics.ts';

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

const NO_STORY = { branch: null, story: null, mergedAt: null, title: null, built: false };

/** The PRs GitHub is waiting on your review for, and your own open ones, are units of work too, with or without a story. */
function startAskedWorks(ctx: BuildContext, works: Map<string, Work>, start: Start): void {
  const review = ctx.facts.review;
  review.kickRequested(ctx.nowMs);
  for (const request of review.requested()) {
    const key = prWorkKey(request.repo, request.number);
    if (!works.has(key)) {
      start({ key, repo: request.repo, number: request.number, ...NO_STORY });
    }
  }
}

/** A PR a session has claimed a build, rebuild or fix for is a unit of work even with no story yet. */
function startBuildingWorks(ctx: BuildContext, works: Map<string, Work>, start: Start): void {
  const { nowMs, builds } = ctx;
  for (const build of builds.pending()) {
    if (!build.repo || !build.number) {
      continue;
    }
    const key = prWorkKey(build.repo, build.number);
    if (!works.has(key) && builds.stateOf(build, nowMs) === 'building') {
      start({ key, repo: build.repo, number: build.number, ...NO_STORY });
    }
  }
}

/** A PR GitHub is waiting on your review for, or a PR a session has claimed a build, rebuild or fix for, is a unit of work too. */
function startRequestedWorks(ctx: BuildContext, works: Map<string, Work>, start: Start): void {
  startAskedWorks(ctx, works, start);
  startBuildingWorks(ctx, works, start);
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
  startStoredWorks({ ctx, works, start, stored, localStoryList });
  const toldHeads = new Map(
    readEntries.flatMap((entry) =>
      entry.told_head_oid ? [[entry.story.id, entry.told_head_oid] as const] : [],
    ),
  );
  assignCards(works, stored, review);
  return { works, stories, localStoryList, localCheckouts, toldHeads };
}

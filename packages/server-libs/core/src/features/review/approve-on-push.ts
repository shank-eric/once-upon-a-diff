/*
 * A push counts as approving the story only once its chapters are written: a push made while any is unwritten approves
 * nothing and is consumed like a fetch (origin's tip becomes the baseline), and only a later push of the complete story
 * approves. `lookForPush` reads the local `origin/<branch>` ref (no network) and compares it with the baseline
 * stories/src/pushed.ts keeps. It approves only when origin's tip IS the eligible head (the told head, or the told head
 * with only clean merges of the default branch on top, `isPlainMergeOn`), the tip differs from the baseline, and the
 * newest reflog entry of the ref set this tip and reads `update by push`: a fetch, a tip past the head or a ref with no
 * reflog approves nothing. The story is then approved at the tip with `via: 'push'` (the `approved` event, the
 * storyteller's run finishing and the card's column follow as for a click). Every look that decides moves the baseline to
 * the tip it saw, so an undone approval is never given again without a new push; a look that cannot decide (git trouble)
 * leaves it for the next. Run by the bridge's timer and board builds (the watcher) and by the page's Push, right after its
 * own push (which needs no reflog entry). The story records no time for its last chapter, so a push first looked at after
 * the last chapter landed (the bridge was down, or the 30 s timer had not come round) counts as made after it.
 */
import { newestReflogAsync, refStateAsync } from '@once-upon-a-diff/adapters/git';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { refreshLocal } from '@once-upon-a-diff/stories/local/diff';
import { originTipOf, readPushed, writePushed } from '@once-upon-a-diff/stories/pushed';
import { unwrittenCount } from '@once-upon-a-diff/stories/skeleton';
import { isDecided } from '@once-upon-a-diff/stories/story-state';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { approveAtHead } from './approve-runs.ts';
import { plainMergeVerdict } from './carry-approval.ts';
import { isLocalStory } from './story-lists.ts';

/** What a look needs of a story's list entry, so a caller that has listed the stories passes it in. */
export type PushStory = Pick<
  ReturnType<StoryStore['list']>[number],
  'id' | 'dir' | 'repo_path' | 'branch' | 'title'
>;

export interface PushDeps {
  home: string;
  stories: StoryStore;
  inbox: Inbox;
  warn?: (line: string) => void;
}

interface Subject {
  id: string;
  dir: string;
  meta: LocalMeta;
  checkout: string;
  branch: string;
  toldHead: string;
}

function localStoryOf(stories: StoryStore, id: string): PushStory | null {
  const found = stories.get(id);
  return found && isLocalStory(found) ? found : null;
}

/** The local story's branch, checkout and told head, or null when a push cannot mean anything for it (a PR story, a branch that is not a feature branch, no checkout). */
function subjectOf(stories: StoryStore, id: string, listed?: PushStory): Subject | null {
  const story = listed ?? localStoryOf(stories, id);
  if (!story || !story.repo_path || !isFeatureBranch(story.branch)) {
    return null;
  }
  const meta = readMeta(story.dir) as LocalMeta;
  const placed = { ...meta, repo_path: story.repo_path };
  const toldHead = meta.told_head_oid || meta.head_oid;
  if (!story.branch || typeof meta.head !== 'string' || !toldHead) {
    return null;
  }
  return {
    id,
    dir: story.dir,
    meta,
    checkout: gitDirOf(placed),
    branch: story.branch,
    toldHead,
  };
}

type Verdict = { verdict: 'approve'; head: string } | { verdict: 'skip' | 'wait' };

const originRefOf = (branch: string): string => `refs/remotes/origin/${branch}`;

/** Whether the ref's newest reflog entry is the push that set `tip`: a fetch, no reflog or another tip is `skip`, git trouble `wait`. */
async function pushedTip(subject: Subject, tip: string): Promise<Verdict> {
  const { entry, failed } = await newestReflogAsync(subject.checkout, originRefOf(subject.branch));
  if (failed) {
    return { verdict: 'wait' };
  }
  return entry?.oid === tip && entry.message === 'update by push'
    ? { verdict: 'approve', head: tip }
    : { verdict: 'skip' };
}

/** Whether a push that left origin at `tip` approves the story (see the header): `wait` when git cannot say yet. */
async function verdictOf(
  { stories }: PushDeps,
  subject: Subject,
  tip: string,
  justPushed: boolean,
): Promise<Verdict> {
  if (isDecided(readReviewRecord(stories, subject.id))) {
    return { verdict: 'skip' };
  }
  if (tip !== subject.toldHead) {
    const merged = plainMergeVerdict(subject.checkout, subject.toldHead, tip);
    if (merged !== 'plain') {
      return { verdict: merged === 'not' ? 'skip' : 'wait' };
    }
  }
  if (unwrittenCount(subject.dir) > 0) {
    return { verdict: 'skip' };
  }
  return justPushed ? { verdict: 'approve', head: tip } : pushedTip(subject, tip);
}

/**
 * One look at a story's branch on origin. True when it approved the story. `assumeMoved` (the page's Push, which has just
 * pushed) takes a story with no baseline yet as one that origin did not hold before, and needs no reflog entry. `story` is
 * the story's list entry when the caller has it (reading the id again reads every story folder).
 */
export async function lookForPush(
  deps: PushDeps,
  id: string,
  { assumeMoved = false, story }: { assumeMoved?: boolean; story?: PushStory } = {},
): Promise<boolean> {
  const subject = subjectOf(deps.stories, id, story);
  if (!subject) {
    return false;
  }
  const moved = await movedOrigin(deps.home, subject, assumeMoved);
  if (!moved) {
    return false;
  }
  const { tip, compared } = moved;
  const decided: Verdict =
    compared && tip ? await verdictOf(deps, subject, tip, assumeMoved) : { verdict: 'skip' };
  if (decided.verdict === 'wait') {
    return false;
  }
  const approved = decided.verdict === 'approve' && approveAt(deps, subject, decided.head);
  writePushed(deps.home, id, tip);
  return approved;
}

/** Origin's tip when it is not the baseline (null tip: no such branch; `compared`: there was a baseline, or the page just pushed), or null when it has not moved or git could not say. */
async function movedOrigin(
  home: string,
  subject: Subject,
  assumeMoved: boolean,
): Promise<{ tip: string | null; compared: boolean } | null> {
  const origin = await refStateAsync(subject.checkout, originRefOf(subject.branch));
  if (origin.state === 'failed') {
    return null;
  }
  const tip = origin.state === 'tip' ? origin.oid : null;
  const stored = readPushed(home, subject.id);
  return stored && stored.oid === tip ? null : { tip, compared: !!stored || assumeMoved };
}

/** The base the approval records: the told one for the told head, else the story's base as it is with the merge on top. */
function baseOidOf(subject: Subject, head: string): string | null {
  const { meta, toldHead } = subject;
  const placed = head === toldHead ? meta : refreshLocal(subject.dir, meta);
  const base = head === toldHead ? meta.told_base_oid : placed.base_oid;
  return base || meta.base_oid || null;
}

function approveAt(deps: PushDeps, subject: Subject, head: string): boolean {
  const { stories, inbox, home, warn } = deps;
  const { id, meta, toldHead } = subject;
  const story = stories.get(id);
  const repo = storyRepo(meta);
  return approveAtHead(
    { home, stories, inbox },
    {
      id,
      ref: { story: id, kind: 'local', title: story?.title, repo },
      branch: subject.branch,
      checkout: meta.repo_path || story?.repo_path || null,
      base: meta.base || null,
      headOid: head,
      baseOid: baseOidOf(subject, head),
      via: 'push',
      ...(head !== toldHead && { rebasedFrom: toldHead, carriedVia: 'merge' as const }),
    },
    { id, repo, branch: subject.branch },
    warn,
  );
}

/** After an explicit undo of an approval: the baseline takes origin's tip as it is, so a push made while it was approved is not counted again. */
export function rememberOrigin(
  { home, stories }: Pick<PushDeps, 'home' | 'stories'>,
  id: string,
): void {
  const subject = subjectOf(stories, id);
  const tip = subject && originTipOf(subject.checkout, subject.branch);
  if (tip) {
    writePushed(home, id, tip);
  }
}

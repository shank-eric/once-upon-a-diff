/**
 * A local story follows its branch onto the PR. Told over a branch that was not pushed yet, a story is local; once the
 * branch's commits reach its card's PR (the same change in every file, see `prMatchOf`: a rebase gives new commit ids and
 * the same patches) the story is the PR's: its chapters are published as the PR's story (kind `github`, under the PR's
 * id), what was read and where you were are copied to the PR's state, and the local story is retired with the `pr` mark so it
 * counts as done. The local story stays readable where it was.
 *
 * The approval is carried as a `manual` reviewed mark at the approval's time, since a PR story has no Approve of its own: it
 * is the reviewer's own word, read as hand-marked activity. It is carried only when it was given for the change the PR
 * carries (its own range matches the PR's, see `prMatchOf`: a lapsed approval over a commit the PR does not carry, then
 * retold, is not) and is under APPROVED_DAYS old; a lapsed one qualifies (a regenerated lockfile lapses it; that is the case
 * this exists for). Residual risk, accepted: a lockfile ignored by `prMatchOf` may resolve different versions than the story
 * was told over. The safeguard is that nothing is carried as viewed: a PR story's Viewed marks are GitHub's, so the lockfile
 * (like every file) reads as unviewed on the PR. The chapters' refs are moved to where the PR's diff has the lines
 * (`remapRefs`), and the reads' commits are the PR's head.
 *
 * Publishing and carrying are two steps, so a follow that stops between them (a throw, the bridge going down) leaves
 * `follow.json` in the local story's state: the next pass finds the story the follow published and carries into it. The
 * local story is not retired until the PR has its story, and until then the watcher keeps its `pr` mark off it.
 *
 * A PR whose diff is not the story's (a commit the story was not told over) is not followed: nothing is published, the
 * local story stays as it is and its update flow runs. A PR that has a story already is left alone. It lives here, not in
 * features/review, because it publishes (features/publishing) and the watcher in review only calls it through a hook.
 */
import path from 'node:path';
import { diffText } from '@once-upon-a-diff/adapters/git';
import { writeStoredPr } from '@once-upon-a-diff/foundation/gh';
import { makeTempDir, removeDir, writeText } from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { stateKeyForPr } from '@once-upon-a-diff/terms/ids';
import { buildStory } from '@once-upon-a-diff/stories/story-build';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import type { Plan } from '@once-upon-a-diff/stories/chapters';
import type { StoryRun } from '@once-upon-a-diff/stories/story-tool';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { recordPublishedCard } from '../../features/cards/story-card.ts';
import { publishPrStory } from '../../features/publishing/publish.ts';
import { remapRefs, type FollowOutcome, type Range } from '../../features/review/follow-pr.ts';
import type { BranchPr } from '../../features/review/github-checks.ts';
import type { LocalStories } from '../../features/review/github-watcher/local-stories.ts';
import type { LocalEntry } from '../../features/review/story-lists.ts';
import {
  approvalCarries,
  finishFollow,
  noteBegun,
  unfinished,
  type Begun,
} from './follow-state.ts';
import { carriedBase, toldOf, type Told } from './follow-told.ts';
import { heldUnindexed } from './follow-unindexed.ts';

/** What the follow asks of the outside: GitHub's last word on the PR, and where to say what went wrong. */
export interface FollowDeps {
  stories: StoryStore;
  home: string;
  info(repo: string, number: number): PrInfo | null;
  log?: (line: string) => void;
}

const quiet: StoryRun = {
  say: () => undefined,
  print: () => undefined,
  fail: () => undefined,
  extra: {},
};

/**
 * Whether the local story's record lets it follow: no mark yet, or the `pr` mark a check wrote. A hand mark, and a hand unmark
 * (a mark with `at: null`, the decision the checks leave alone), do not.
 */
function mayFollow(stories: StoryStore, id: string): boolean {
  const mark = readReviewRecord(stories, id)?.mark;
  return !mark || (mark.by === 'pr' && mark.at !== null);
}

/** Writes the folder `publishPrStory` takes: the local chapters, the PR's pr.json and its diff. */
function sourceOf(
  dir: string,
  plan: Plan,
  pr: {
    repo: string;
    number: number;
    headOid: string;
    baseOid: string;
    info: PrInfo;
    diff: string;
  },
): void {
  const { repo, number, info } = pr;
  writeJsonAtomic(path.join(dir, 'chapters.json'), plan);
  writeStoredPr(dir, {
    number,
    url: info.url,
    title: info.title,
    author: info.author ?? null,
    headBranch: info.branch,
    baseOid: pr.baseOid,
    headOid: pr.headOid,
    repo,
  });
  writeText(path.join(dir, 'pr.diff'), pr.diff);
}

/** Builds the PR's story from the local chapters, moved onto the PR's diff, and publishes it; throws when the gate refuses. */
async function publishFollowed(
  deps: FollowDeps,
  told: Told,
  pr: { number: number; info: PrInfo; range: Range },
  begin: () => void,
): Promise<{ id: string }> {
  const { repo, checkout, dir } = told;
  const { range } = pr;
  const scratch = makeTempDir('once-upon-follow-');
  try {
    const plan = readJson<Plan>(path.join(dir, 'chapters.json'), {}) ?? {};
    remapRefs(checkout, { base: told.base, head: told.head }, range, plan);
    sourceOf(scratch, plan, {
      repo,
      number: pr.number,
      headOid: range.head,
      baseOid: range.base,
      info: pr.info,
      diff: diffText(checkout, range.base, range.head),
    });
    await buildStory({ dir: scratch, noBridge: true, allowUncovered: false }, quiet);
    begin(); // from here on a stop leaves the PR story with no state: the note says so
    const published = publishPrStory(deps.home, { dir: scratch, allowUncovered: false });
    recordPublishedCard(deps.home, { story: published.id, card: readMeta(dir)?.card });
    return published;
  } finally {
    removeDir(scratch);
  }
}

/** Where a follow stands once the PR story exists: ours (a follow of this PR published it and stopped before carrying) is finished, any other is left alone. */
function finishOwn(
  deps: FollowDeps,
  told: Told,
  there: { id: string },
  pr: { number: number; now: Date },
): FollowOutcome {
  const { stories } = deps;
  const id = told.id;
  const begun = unfinished(stories, id, told.repo, pr.number);
  const published = readMeta(stories.dirOf(there.id) ?? '')?.head_oid;
  if (!begun || published !== begun.head) {
    return 'settled';
  }
  recordPublishedCard(deps.home, { story: there.id, card: readMeta(told.dir)?.card });
  const prStory = { id: there.id, key: stateKeyForPr(told.repo, pr.number) };
  finishFollow(stories, { id, toldHead: told.head, now: pr.now }, prStory, begun);
  return 'followed';
}

/** Publishes the PR's story and carries the state over; `retry` when the PR's head is not what the story was told over. */
async function publishAndFinish(
  deps: FollowDeps,
  told: Told,
  pr: { number: number; info: PrInfo; headOid: string; now: Date },
): Promise<FollowOutcome> {
  const { stories } = deps;
  const { id, repo } = told;
  const { number } = pr;
  const base = carriedBase(told, pr.headOid);
  if (!base) {
    deps.log?.(
      `story ${id} did not follow ${repo}#${number}: the PR's head ${pr.headOid.slice(0, 7)} is not (yet) what the story was told over`,
    );
    return 'retry';
  }
  const range = { base, head: pr.headOid };
  const begun: Begun = {
    repo,
    number,
    head: pr.headOid,
    approve: approvalCarries(stories, { id, checkout: told.checkout }, range, pr.now),
  };
  const published = await publishFollowed(deps, told, { number, info: pr.info, range }, () =>
    noteBegun(stories, id, begun),
  );
  const prStory = { id: published.id, key: stateKeyForPr(repo, number) };
  finishFollow(stories, { id, toldHead: told.head, now: pr.now }, prStory, begun);
  return 'followed';
}

/** Finishes our own earlier follow when the PR has its story, leaves an unindexed one alone, else publishes. */
async function followOrPublish(
  deps: FollowDeps,
  told: Told,
  pr: { number: number; info: PrInfo; headOid: string; now: Date },
): Promise<FollowOutcome> {
  const there = deps.stories.find(told.repo, pr.number);
  if (there) {
    return finishOwn(deps, told, there, pr);
  }
  return heldUnindexed(deps, told, pr.number) ? 'retry' : publishAndFinish(deps, told, pr);
}

/**
 * Makes the local story the PR's story when the branch's PR carries what it was told over. Resolves `followed` when the PR
 * has the story and the local one is retired, `settled` when there is nothing to follow (the PR has a story of its own, or
 * the story was marked by hand), and `retry` when it did not or could not: the next pass tries again, and the local story is
 * not retired meanwhile (a story that cannot follow yet must not be marked done with no PR story).
 */
export async function followPr(
  deps: FollowDeps,
  entry: LocalEntry,
  found: BranchPr,
  now: Date = new Date(),
): Promise<FollowOutcome> {
  const { stories } = deps;
  const { number, head_oid: headOid } = found;
  const told = toldOf(stories, entry);
  if (!told) {
    return 'settled'; // told over no commits it knows: nothing to compare
  }
  const info = deps.info(told.repo, number);
  if (!info || !headOid) {
    return 'retry'; // GitHub's facts are not loaded yet
  }
  if (info.state !== 'open' || !mayFollow(stories, told.id)) {
    return 'settled';
  }
  try {
    return await followOrPublish(deps, told, { number, info, headOid, now });
  } catch (error) {
    deps.log?.(
      `story ${told.id} did not follow ${told.repo}#${number}: ${(error as Error).message}`,
    );
    return 'retry';
  }
}

/** Sets the watcher's follow hook: what the bridge does when a local story's branch has an open PR. */
export function wireFollow(review: LocalStories, deps: FollowDeps): void {
  review.followPr = (entry, found) => followPr(deps, entry, found);
}

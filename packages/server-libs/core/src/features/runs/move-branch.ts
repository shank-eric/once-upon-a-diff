/*
 * A card's branch changed (`backlog branch`): the card is what the board reads, each open run of the card keeps its own
 * copy, and the card's local story names the branch too, so all three move. The card is written first, then the runs and
 * the story: after a crash, running it again finishes the move.
 */
import path from 'node:path';
import { readJson, writeJsonKeepingTime } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { originTipOf, writePushed } from '@once-upon-a-diff/stories/pushed';
import { readReviewRecord } from '@once-upon-a-diff/stories/review-record';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isLanded } from '@once-upon-a-diff/state/queues/backlog/cards/state';

export interface BranchMove {
  id: string;
  from: string | null;
  to: string;
  runsMoved: number;
  /** the card and every open run were on `to` already: nothing was written */
  unchanged: boolean;
}

const bare = (ref: string): string => ref.replace(/^refs\/heads\//, '');

/** The head after a rename: the new branch, in the form the old head had, when the head was the story's old branch. */
function headAfter(meta: StoryMeta, branch: string): string | undefined {
  const named = !!meta.branch && !!meta.head && bare(meta.head) === bare(meta.branch);
  if (!named || !meta.head) {
    return meta.head;
  }
  return meta.head.startsWith('refs/heads/') ? `refs/heads/${branch}` : branch;
}

const isSettled = (stories: StoryStore, id: string): boolean => {
  const mark = readReviewRecord(stories, id)?.mark?.by;
  return mark === 'pr' || mark === 'delivered';
};

const metaFileOf = (home: string, story: string | null | undefined): string | null => {
  const dir = story ? new StoryStore({ home }).dirOf(story) : null;
  return dir ? path.join(dir, 'meta.json') : null;
};

const isOtherCards = (meta: StoryMeta, item: BacklogItem): boolean =>
  !!meta.card && meta.card !== item.id;

/** The card's local story, when it records this card (or none) and is still in review. */
function storyToMove(home: string, item: BacklogItem) {
  const file = metaFileOf(home, item.story);
  const meta = file ? readJson<StoryMeta>(file, null) : null;
  if (!item.story || !file || !meta) {
    return null;
  }
  if (meta.kind !== 'local' || isOtherCards(meta, item)) {
    return null;
  }
  return isSettled(new StoryStore({ home }), item.story) ? null : { id: item.story, file, meta };
}

/** The card's story follows a renamed branch. */
function moveStory(home: string, item: BacklogItem, branch: string): void {
  const found = storyToMove(home, item);
  if (!found) {
    return;
  }
  const { id, file, meta } = found;
  const head = headAfter(meta, branch);
  if (meta.branch === branch && head === meta.head) {
    return;
  }
  if (meta.branch !== branch) {
    writePushed(home, id, originTipOf(gitDirOf(meta), branch));
  }
  writeJsonKeepingTime(file, { ...meta, branch, head });
}

export function moveBranch(
  home: string,
  card: string,
  branch: string | null | undefined,
  who?: string | null,
): BranchMove {
  const store = new BacklogStore(home);
  const item = store.items().find((one) => one.id === card);
  if (!item) {
    throw new Error(`no backlog item ${card}`);
  }
  if (!branch) {
    throw new Error('a new branch is needed: once-upon backlog branch ID NEW-BRANCH');
  }
  if (isLanded(item)) {
    throw new Error(`${item.id} is done: its work landed, so it has no branch to move`);
  }
  const registry = new AgentRegistry(home);
  const open = registry.agents().filter((one) => one.card === item.id && runIsOpen(one));
  let runsMoved = 0;
  if (item.branch !== branch) {
    store.start(item.id, { branch, repo: item.repo, by: who });
  }
  // a card whose branch was already this one (planned, never started) is still linked to its work by the move
  if (item.repo) {
    store.attach(item.id, { repo: item.repo, branch, by: who });
  }
  moveStory(home, item, branch);
  for (const run of open) {
    if (run.branch !== branch) {
      registry.setBranch(run.name, branch, { sid: run.sid, run: run.run, by: who });
      runsMoved++;
    }
  }
  return {
    id: item.id,
    from: item.branch,
    to: branch,
    runsMoved,
    unchanged: item.branch === branch && !runsMoved,
  };
}

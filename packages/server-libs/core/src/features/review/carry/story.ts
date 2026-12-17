import {
  branchMovedPastAsync,
  commitOf,
  defaultBranchBases,
  defaultBranchRefOf,
} from '@once-upon-a-diff/adapters/git';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { carriedFrom } from '@once-upon-a-diff/stories/story-carried';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { localEntries, type LocalEntry } from '../story-lists.ts';
import { clearApproval } from '../approve.ts';

/** The card's stored item (an agent's, ADR-29, included); a run whose card nothing stores has the run's own repo and branch. */
function cardItemOf(home: string, run: Pick<LedgerAgent, 'card' | 'repo' | 'branch'>) {
  const found = new BacklogStore(home).items().find((one) => one.id === run.card);
  return found ?? { repo: run.repo, branch: run.branch, state: 'started', story: null };
}

/** The story the card's slot names (the card's newest local story on its branch only when the slot is empty) and its stored approval; null for a card that is dropped or has no repo or branch. */
export function approvedStoryOf(
  home: string,
  run: Pick<LedgerAgent, 'card' | 'repo' | 'branch'>,
  now: number,
) {
  const item = cardItemOf(home, run);
  if (!item.branch || !item.repo || isDropped(item)) {
    return null;
  }
  const stories = new StoryStore({ home });
  const entries = localEntries(stories, { now });
  const entry = item.story
    ? entries.find((one) => one.story.id === item.story)
    : entries.find(
        (one) => one.story.branch === item.branch && sameRepo(one.story.repo, item.repo),
      );
  return entry
    ? { stories, branch: item.branch, entry, approval: readApproval(stories, entry.story.id) }
    : null;
}

/**
 * Deletes the approval of the card's newest local story when new work starts on it (an author's build or a fixer without
 * `--rebase`, `--deploy-fix` or `--conflict-fix`); returns the line to print, or null when nothing was cleared. A plan
 * author and every other role never touch it. With `reported` (a fix recorded after the fact), an approval that already
 * names that commit or the branch tip stays: it was given for this very work.
 */
export function clearForNewWork(
  home: string,
  start: {
    card: string;
    role: string | null;
    plan?: boolean;
    keeps?: boolean;
    reported?: string;
    repo?: string | null;
    branch?: string | null;
  },
  now = Date.now(),
): string | null {
  const isNewWork =
    (start.role === 'author' && !start.plan) || (start.role === 'fixer' && !start.keeps);
  const found = isNewWork ? approvedStoryOf(home, start, now) : null;
  if (!found?.approval || namesReported(found, start.reported)) {
    return null;
  }
  if (!clearApproval(found.stories, found.entry.story.id)) {
    return null;
  }
  return `approval cleared: new work starts on ${found.entry.story.id} (approved ${found.approval.head_oid.slice(0, 7)})`;
}

/** Whether the approval already names the reported commit or the tip of the story's branch. */
function namesReported(
  found: NonNullable<ReturnType<typeof approvedStoryOf>>,
  reported: string | undefined,
): boolean {
  const { entry, approval } = found;
  if (!reported || !approval || !entry.repo_path) {
    return false;
  }
  const names = [commitOf(entry.repo_path, reported) ?? reported];
  if (entry.head_ref) {
    names.push(commitOf(entry.repo_path, entry.head_ref) ?? '');
  }
  return names.includes(approval.head_oid);
}

/** The commit a card's story was first approved for (through any carries): the sha a critic of a kept-approval fix checks the delta from. */
export function approvedCommitOf(home: string, card: string, now = Date.now()): string | null {
  const approval = approvedStoryOf(home, { card, repo: null, branch: null }, now)?.approval;
  return approval ? carriedFrom(approval) : null;
}

export const isFinishedFixer = (run: LedgerAgent): run is LedgerAgent & { card: string } =>
  run.role === 'fixer' && run.state === 'done' && !!run.card;

function retellEntry(home: string, run: LedgerAgent, now: number): LocalEntry | null {
  const item = cardItemOf(home, run);
  if (!item.branch || !item.repo || isDropped(item)) {
    return null;
  }
  const entries = localEntries(new StoryStore({ home }), { now });
  return (
    (item.story ? entries.find((one) => one.story.id === item.story) : undefined) ??
    entries.find(
      (one) => one.story.branch === item.branch && sameRepo(one.story.repo, item.repo),
    ) ??
    null
  );
}

const isRetellable = (
  entry: LocalEntry | null,
): entry is LocalEntry & { repo_path: string; head_ref: string; told_head_oid: string } =>
  !!entry?.repo_path && !!entry.head_ref && !!entry.told_head_oid && !entry.approval;

/**
 * The card id a finished fixer run owes a retell on: its card has a local story that is not approved (a carried approval counts)
 * and the branch tip has moved past the commit the story was told over, by the board's own rule (`branchMovedPastAsync`, which
 * a pure rebase does not trip). The story is the newest on the card's branch, else the one the card holds. Null for any other
 * run, a landed or dropped card, a story with no told commit, or a story in step.
 */
export async function retellOwed(
  home: string,
  run: LedgerAgent,
  now = Date.now(),
): Promise<string | null> {
  if (!isFinishedFixer(run)) {
    return null;
  }
  const entry = retellEntry(home, run, now);
  if (!isRetellable(entry)) {
    return null;
  }
  const tip = commitOf(entry.repo_path, entry.head_ref);
  if (!tip) {
    return null;
  }
  const found = defaultBranchRefOf(entry.repo_path);
  const bases = found ? defaultBranchBases(found) : [];
  const moved = await branchMovedPastAsync(entry.repo_path, entry.told_head_oid, tip, bases);
  return moved ? run.card : null;
}

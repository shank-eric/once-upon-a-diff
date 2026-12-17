/*
 * `card settle --rule worktree`: on an open card, clears the stored worktree path that git no longer lists and the disk no longer has, or that is
 * the repo's main checkout (the same `unlink` Clean up writes). It never touches a folder, a branch or a card's state. A repo with no known checkout,
 * a git list that failed, a folder on disk that git does not list (only reported), a closed card and a card with an open run (not one parked on a story review) are left alone.
 */
import { existsSync } from 'node:fs';
import { linkedWorktrees } from '@once-upon-a-diff/adapters/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { runIsOpenOffReview } from '@once-upon-a-diff/state/records/agents/events';
import { cachedListing, checkoutsOf, type SettleDeps } from './settle-sweep.ts';
import { runsNaming } from './settle-facts.ts';
import { isMainFolder, real, resolved, type WorktreeListing } from './settle-worktrees.ts';

export const WORKTREE_RULE = 'worktree';
const RUN_OPEN = 'a run is open, not parked on a story review';
export const WORKTREE_RULE_TEXT = 'a stored worktree path that is gone or a main checkout';

type PathDeps = Pick<SettleDeps, 'agents' | 'checkoutOf' | 'checkoutsOf' | 'listWorktrees'>;

export interface PathRow {
  item: BacklogItem;
  /** clear: write the unlink; keep: nothing to do; report: on disk, not listed, left for a person */
  kind: 'clear' | 'keep' | 'report';
  why: string;
}

export interface PathsWritten {
  cleared: number;
  skipped: number;
}

const row = (item: BacklogItem, kind: PathRow['kind'], why: string): PathRow => ({
  item,
  kind,
  why,
});

function judgePath(item: BacklogItem, stored: string, checkouts: string[], list: WorktreeListing) {
  const listings = checkouts.map((checkout) => ({ checkout, entries: list(checkout) }));
  const failed = listings.find((one) => !one.entries);
  if (!checkouts.length) {
    return row(item, 'keep', "its repo's checkout is not known");
  }
  if (failed) {
    return row(item, 'keep', 'git could not list the worktrees of its repo');
  }
  const lists = listings.map((one) => one.entries ?? []);
  const linked = new Set(lists.flatMap(linkedWorktrees).map((one) => real(one.path)));
  const here = resolved(stored);
  if (isMainFolder(stored, lists)) {
    return row(item, 'clear', `its worktree ${stored} is the repo's main checkout`);
  }
  if (linked.has(here)) {
    return row(item, 'keep', 'git lists it');
  }
  return existsSync(stored)
    ? row(item, 'report', `its worktree ${stored} is on disk but git does not list it`)
    : row(
        item,
        'clear',
        `its worktree ${stored} is gone: git does not list it and the folder is not on disk`,
      );
}

/** What the rule would do for each open card that stores a worktree path: reads and asks git, writes nothing. */
export async function planWorktreePaths(home: string, deps: PathDeps): Promise<PathRow[]> {
  const runs = runsNaming(deps.agents());
  const list = cachedListing(deps);
  return new BacklogStore(home)
    .items()
    .filter((item) => !isClosed(item) && item.worktree)
    .map((item) =>
      runs.get(item.id)?.some(runIsOpenOffReview)
        ? row(item, 'keep', RUN_OPEN)
        : judgePath(item, item.worktree as string, checkoutsOf(deps)(item.repo), list),
    );
}

/** Writes the unlink for each `clear` row, unless the card closed, its path changed or a run opened on it since the read. */
export function writeWorktreePaths(
  home: string,
  rows: PathRow[],
  deps: Pick<SettleDeps, 'agents'>,
): PathsWritten {
  const store = new BacklogStore(home);
  const runs = runsNaming(deps.agents());
  const current = new Map(store.items().map((one) => [one.id, one]));
  const result: PathsWritten = { cleared: 0, skipped: 0 };
  for (const { item } of rows.filter((one) => one.kind === 'clear')) {
    const now = current.get(item.id);
    const skip =
      !now ||
      isClosed(now) ||
      now.worktree !== item.worktree ||
      runs.get(item.id)?.some(runIsOpenOffReview);
    if (!skip) {
      store.unlink(item.id, item.worktree as string, `settle:${WORKTREE_RULE}`);
    }
    result[skip ? 'skipped' : 'cleared'] += 1;
  }
  return result;
}

/** The dry run's text for the rule: the count, then a line per card to clear or to report (id, source and reason; never a title). */
export function worktreePathLines(rows: PathRow[]): string[] {
  const clearing = rows.filter((one) => one.kind === 'clear');
  const reported = rows.filter((one) => one.kind === 'report');
  const kept = new Map<string, number>();
  for (const one of rows.filter((one) => one.kind === 'keep')) {
    kept.set(one.why, (kept.get(one.why) ?? 0) + 1);
  }
  const line = (label: string) => (one: PathRow) =>
    `${label}  ${one.item.id}  ${one.item.source}  ${one.why}`;
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return [
    `would clear ${plural(clearing.length, 'stored worktree path')}; ${plural(rows.length, 'open card')} store${rows.length === 1 ? 's' : ''} one`,
    `  ${WORKTREE_RULE} ${WORKTREE_RULE_TEXT}: ${clearing.length}`,
    `kept: ${kept.size ? [...kept].map(([why, count]) => `${count} ${why}`).join('; ') : 'none'}`,
    `reported, not cleared (on disk, not listed by git): ${reported.length}`,
    ...clearing.map(line(WORKTREE_RULE)),
    ...reported.map(line('report')),
  ];
}

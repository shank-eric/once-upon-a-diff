import path from 'node:path';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { moveFileInto } from '@once-upon-a-diff/adapters/stores/fs/files';
import { slug } from '@once-upon-a-diff/terms/ids';
import { runIsOpen } from '../../records/agents/events.ts';
import { AgentRegistry } from '../../records/agents/registry/index.ts';
import { isClosed } from './card-state.ts';
import type { BacklogItem } from './types.ts';
import { isWorktreesFolder } from './worktree-check.ts';

/**
 * A landed card's `<branch>.notes.md` and the plan check's `check-<branch>.notes.md` move into `<worktrees>/notes-archive/` (the
 * worktrees folder is the one its worktree link sits in; a link to a main checkout archives nothing), under a dated or numbered name when that name is taken. A file an open
 * card names, or one an open run still uses, stays. No link, no notes file or a move that fails leaves the landing as it is.
 */
export function archiveNotes(home: string, item: BacklogItem, items: BacklogItem[]): void {
  if (!item.worktree || !item.branch) {
    return;
  }
  const trees = path.dirname(item.worktree);
  if (!isWorktreesFolder(trees)) {
    return;
  }
  const name = slug(item.branch);
  const inUse = notesInUse(home, item.id, items);
  for (const file of [`${name}.notes.md`, `check-${name}.notes.md`]) {
    if (inUse(file, item.branch)) {
      continue;
    }
    try {
      moveFileInto(path.join(trees, file), path.join(trees, 'notes-archive'));
    } catch (error) {
      console.warn(`landing ${item.id}: could not archive ${file}: ${String(error)}`);
    }
  }
}

/** Whether a notes file is still needed: another card not done or dropped names it, or an open run has that notes file or branch. */
function notesInUse(
  home: string,
  landedId: string,
  items: BacklogItem[],
): (file: string, branch: string) => boolean {
  const openText = items
    .filter((card) => card.id !== landedId && !isClosed(card))
    .map((card) => `${card.title}\n${card.note ?? ''}`)
    .join('\n');
  const { board } = readSettings(home);
  const openRuns = new AgentRegistry(home, {
    ledger: board.ledgerFile,
    progress: board.progressFile,
  })
    .agents()
    .filter(runIsOpen);
  return (file, branch) =>
    openText.includes(file) ||
    openRuns.some((run) => run.branch === branch || path.basename(run.notes ?? '') === file);
}

/**
 * A landed card's runs still parked in review (a storyteller's, say) are over: finished "landed at <sha>" with the ledger line
 * `agent finish` writes, so the card is never in Ready to review. One run that will not finish is logged and skipped: the card is landed.
 */
export function finishParkedRuns(home: string, id: string, sha: string | null): void {
  const { board } = readSettings(home);
  const registry = new AgentRegistry(home, {
    ledger: board.ledgerFile,
    progress: board.progressFile,
  });
  for (const run of registry.agents()) {
    if (run.card !== id || !run.review || !runIsOpen(run)) {
      continue;
    }
    try {
      registry.finish(run.name, {
        sid: run.sid,
        run: run.run,
        noCommit: true,
        by: 'land',
        outcome: sha ? `landed at ${sha}` : 'landed',
      });
    } catch (error) {
      console.warn(`landing ${id}: could not finish ${run.name}: ${String(error)}`);
    }
  }
}

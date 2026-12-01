/**
 * What a build reads from files in memory, loaded once before the stages run (`loadInputs`, the one place that reads them), so
 * a stage takes plain data and a later step can hand the same object to a worker thread. Not yet here: the stories, the
 * transcripts, the live registry and the git lookups (the notes list what is left).
 */
import { seenCheckouts } from '@once-upon-a-diff/foundation/repos';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { unreadAnswers } from '@once-upon-a-diff/state/queues/requests/conversation';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';

/** The files a build reads, as plain data. */
export interface BuildInputs {
  /** unread answers by story id (conversation) */
  unreadById: Map<string, number>;
  /** the registered runs and editors (the agents ledger) */
  registered: { agents: LedgerAgent[]; editors: LedgerAgent[] };
  /** the checkouts the board has seen (the repo list) */
  seenCheckouts: string[];
  /** what the worktree scanner has, empty when the worktrees section is off */
  trees: WorktreeFacts[];
}

/** Reads the build's files. `trees` comes from the scanner's memory, given by the caller. `markUnread` is told when the unread answers are read, so the build can time that read alone. */
export function loadInputs(
  home: string,
  nowMs: number,
  trees: WorktreeFacts[],
  markUnread?: () => void,
): BuildInputs {
  const unreadById = unreadAnswers(home, new Inbox(home), nowMs);
  markUnread?.();
  return {
    unreadById,
    registered: readAgents(home),
    seenCheckouts: seenCheckouts(home),
    trees,
  };
}

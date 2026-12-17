// A registry built without the card lookup only records and skips every ADR-25 check.
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/index';

/** Which logs an event also writes its line to: the ledger and the progress file the settings name, the ledger only, or neither. */
export type MirrorMode = 'both' | 'ledger' | 'none';

export function runRegistry(home: string, mirror: MirrorMode = 'both'): AgentRegistry {
  const board = readSettings(home).board;
  return new AgentRegistry(
    home,
    {
      ledger: mirror === 'none' ? null : board.ledgerFile,
      progress: mirror === 'both' ? board.progressFile : null,
    },
    cardLookup(new BacklogStore(home)),
  );
}

/** For the subagent hooks: a hook row is a run with no card and no ADR-25 check, and nothing is minted for it. */
export function hookRegistry(home: string): AgentRegistry {
  const board = readSettings(home).board;
  return new AgentRegistry(home, { ledger: board.ledgerFile, progress: board.progressFile });
}

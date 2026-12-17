import type { LedgerAgent } from '../../records/agents/ledger.ts';

const endedAt = (run: LedgerAgent): number => run.ended?.getTime() ?? 0;

export function isUncheckedConflictFix(
  work: LedgerAgent | undefined,
  critics: LedgerAgent[],
  skipsCritic: boolean | undefined,
): boolean {
  if (!work?.conflictFix || work.state !== 'done' || skipsCritic) {
    return false;
  }
  return !critics.some((critic) => critic.state === 'done' && endedAt(critic) > endedAt(work));
}

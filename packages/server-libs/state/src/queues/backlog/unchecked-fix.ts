import type { LedgerAgent } from '../../records/agents/ledger.ts';

const endedAt = (run: LedgerAgent): number => run.ended?.getTime() ?? 0;

/**
 * Whether the card's latest finished work run is a conflict fix (it kept the approval after an amend nobody read) and no
 * critic has finished since, with the critic not skipped: the card holds in Agent checks until one has.
 */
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

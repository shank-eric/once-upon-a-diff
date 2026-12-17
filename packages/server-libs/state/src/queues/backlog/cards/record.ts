import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import type { LedgerAgent } from '../../../records/agents/ledger.ts';
import type { BacklogItem } from '../types.ts';
import { isAttached, isListed, isOnHold, isSomeday } from './state.ts';

export const isRecordRun = (run: LedgerAgent): boolean =>
  ['helper', 'research'].includes(run.kind ?? '');

export const holdsWork = (item: BacklogItem): boolean =>
  isFeatureBranch(item.branch) || !!item.pr || !!item.story || isAttached(item);

export const isUnclaimed = (item: BacklogItem): boolean =>
  !isListed(item) && !isOnHold(item) && !isSomeday(item) && !holdsWork(item);

export const runsNaming = (agents: LedgerAgent[]): Map<string, LedgerAgent[]> => {
  const byCard = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap((one) => [...(one.earlier ?? []), one])) {
    for (const card of new Set([run.card, run.result?.card])) {
      if (card) {
        byCard.set(card, [...(byCard.get(card) ?? []), run]);
      }
    }
  }
  return byCard;
};

/** A session only a finished run's claim names a card for is placed as if it had no claim, and listed on that card once no later stage can drop it. */
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { focusOf } from './cards.ts';
import { homeOf, type Homes } from './homes.ts';
import { isOpenWork } from './session-work.ts';
import type { ClaimedSession } from './sessions.ts';
import type { BuildContext, Work } from './types.ts';

export interface ClaimedFacts {
  ctx: BuildContext;
  homes: Homes;
  works: Map<string, Work>;
}

function claimedCard(
  { ctx, homes, works }: ClaimedFacts,
  cards: BoardCard[],
  { claim }: ClaimedSession,
): BoardCard | undefined {
  if (!isFeatureBranch(claim.branch)) {
    return undefined;
  }
  const found = homeOf(homes, claim.card, { pr: null, attached: undefined }, cards);
  const work = found && works.get(found.id);
  return found?.kind === 'work' && !found.landed && work && isOpenWork(ctx, work)
    ? found
    : undefined;
}

/** Lists each claiming session on its claimed card if that is open work still on the board, and takes it off its own card. */
export function listClaimedSessions(
  facts: ClaimedFacts,
  claimed: ClaimedSession[],
  cards: BoardCard[],
): void {
  for (const one of claimed) {
    const target = one.card.agents.length ? undefined : claimedCard(facts, cards, one);
    if (!target) {
      continue;
    }
    one.card.sessions = one.card.sessions.filter((view) => view !== one.view);
    if (!one.card.sessions.length) {
      cards.splice(cards.indexOf(one.card), 1);
    }
    delete one.view.thinking;
    delete one.view.researched;
    one.view.listed = true;
    target.sessions.push(one.view);
    Object.assign(target, focusOf(target.sessions));
    Object.assign(one.learned, {
      workKey: target.id,
      repo: one.claim.repo ?? one.repo,
      branch: one.claim.branch,
    });
  }
}

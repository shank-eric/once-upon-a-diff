import { otherOpenHolder } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import type { LearnedCard } from './learned.ts';

/** Whether a twin is the keeper's own bare PR card: made from a PR, with no session and no story but this work's (runs are asked apart). */
export function isBarePrCard(twin: BacklogItem, work: Pick<LearnedCard, 'story'>): boolean {
  return (
    twin.source === 'pr' && !twin.session && (!twin.story || twin.story === (work.story ?? null))
  );
}

/** Whether the keeper may drop the twin: it is a bare PR card and no run names it, so the drop strands nothing. */
export function mayDropTwin(home: string, twin: BacklogItem, work: LearnedCard): boolean {
  return (
    !isListed(twin) &&
    isBarePrCard(twin, work) &&
    runsOf(twin, readAgents(home).agents).length === 0
  );
}

/** The other open card that holds the PR of a recorded card that has none yet. */
export function doubledTwin(
  items: BacklogItem[],
  recorded: BacklogItem | undefined,
  work: LearnedCard,
): BacklogItem | undefined {
  return recorded && !recorded.pr ? otherOpenHolder(items, recorded, work) : undefined;
}

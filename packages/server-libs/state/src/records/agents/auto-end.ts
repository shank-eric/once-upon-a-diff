/* Pure: the one rule behind the SubagentStop hook and the board's dead-runs stage. */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { isSweptRunState } from '@once-upon-a-diff/terms/run-states';
import { runIsOpen } from './events.ts';
import { isCritic, lastActivity, type LedgerAgent } from './ledger.ts';

/** Never a standing helper, an editor or a `--self` run: they idle between requests by design. */
export const canAutoEnd = (
  agent: Pick<LedgerAgent, 'state' | 'name'> & Partial<Pick<LedgerAgent, 'standing' | 'kind'>>,
): boolean =>
  isSweptRunState(agent.state) &&
  !agent.standing &&
  agent.kind !== 'editor' &&
  !isSelfName(agent.name);

/** A `--self` run always ends with its session; any other only when it recorded one and is not parked on your story review. */
export const endsWithItsSession = (
  agent: Pick<LedgerAgent, 'state' | 'name' | 'review' | 'session'>,
): boolean => runIsOpen(agent) && (isSelfName(agent.name) || (!agent.review && !!agent.session));

/** Whether a run's last beat said it was through (N/N): its hand-back, not its work, is what is missing. */
export const finishedItsBeats = (agent: Partial<Pick<LedgerAgent, 'beat'>>): boolean =>
  !!agent.beat && agent.beat.n > 0 && agent.beat.n === agent.beat.of;

/** An author or critic (or no kind) is `failed`, any other kind `done`; an author whose last beat was N/N with a commit above its start tip is `done` with that commit. */
export function endOfStopped(
  agent: Partial<Pick<LedgerAgent, 'kind' | 'beat'>>,
  madeBranch = false,
): {
  state: 'failed' | 'done';
  outcome: string;
} {
  if (agent.kind === 'author' && madeBranch && finishedItsBeats(agent)) {
    return { state: 'done', outcome: 'auto-finished: last beat N/N, branch moved' };
  }
  // a run with no kind counts as work too (same rule as isWorkRun in queues/backlog/phase/index.ts)
  const owesWork = !agent.kind || agent.kind === 'author' || isCritic(agent);
  return owesWork
    ? { state: 'failed', outcome: 'stopped without agent finish' }
    : { state: 'done', outcome: 'auto-finished' };
}

/** null (no verdict, so the 24-hour rule stands) when `wrote` is not a positive number or the run is not one `canAutoEnd` judges. */
export function quietSign(
  agent: Pick<LedgerAgent, 'state' | 'name'> &
    Partial<Pick<LedgerAgent, 'standing' | 'kind'>> &
    Parameters<typeof lastActivity>[0],
  wrote: number | undefined,
): number | null {
  if (!wrote || !Number.isFinite(wrote) || wrote <= 0 || !canAutoEnd(agent)) {
    return null;
  }
  return Math.max(wrote, lastActivity(agent)?.getTime() ?? 0);
}

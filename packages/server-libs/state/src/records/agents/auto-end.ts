/*
 * When a run whose subagent has stopped is ended for it, and how: the one rule behind the SubagentStop hook (registry.ts
 * `autoFinish`, which writes the end) and the board's reading of a run whose transcript has gone quiet (board/stages/dead-runs.ts,
 * which only shows it). Pure.
 */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { isSweptRunState } from '@once-upon-a-diff/terms/run-states';
import { runIsOpen } from './events.ts';
import { isCritic, lastActivity, type LedgerAgent } from './ledger.ts';

/**
 * Whether a run that stopped is ended for it: only a run still `running` or `fixing`, never a standing helper, an editor or a
 * parent session's own run (`--self`), which idle between requests by design.
 */
export const canAutoEnd = (
  agent: Pick<LedgerAgent, 'state' | 'name'> & Partial<Pick<LedgerAgent, 'standing' | 'kind'>>,
): boolean =>
  isSweptRunState(agent.state) &&
  !agent.standing &&
  agent.kind !== 'editor' &&
  !isSelfName(agent.name);

/**
 * Whether a run is closed when its Claude session is gone (the sweep): any open run of any kind (an editor, a standing helper, a
 * plan or question run included) except one parked on your story review, which is the pointer to a review still waiting for you
 * and ends only by its approval. A parent session's own run (`--self`) always ends with its session; any other run must have
 * recorded its session, so one that was not started from a Claude session (a hand-typed `--sid`) is never judged gone.
 */
export const endsWithItsSession = (
  agent: Pick<LedgerAgent, 'state' | 'name' | 'review' | 'session'>,
): boolean => runIsOpen(agent) && (isSelfName(agent.name) || (!agent.review && !!agent.session));

/** Whether a run's last beat said it was through (N/N): its hand-back, not its work, is what is missing. */
export const finishedItsBeats = (agent: Partial<Pick<LedgerAgent, 'beat'>>): boolean =>
  !!agent.beat && agent.beat.n > 0 && agent.beat.n === agent.beat.of;

/**
 * How a stopped run ends. An author's or a critic's run (work that owes a commit or findings, and a run with no kind) is `failed`,
 * so its card shows a failure and not a Done it never reported; any other kind (a helper, a researcher, a storyteller) is `done`.
 * One exception: an author whose last beat was N/N and whose branch holds a commit above its start tip and main (`madeBranch`,
 * the caller's git read) did its work and missed only the hand-back: `done`, and the finish records that commit.
 */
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

/**
 * A run's last sign of life when its transcript is known: the later of the transcript's last write (`wrote`, the adapter's
 * answer in ms) and its last ledger event. null when there is no answer (an entry that is not a positive number) or the run is
 * not one an auto-end judges (`canAutoEnd`): no verdict, so the 24-hour rule stands.
 */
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

import { runIsOpen, runIsWorking, runIsWorkingLive } from '../../../records/agents/events.ts';
import { type LedgerAgent } from '../../../records/agents/ledger.ts';
import { agentKey } from '../claims.ts';
import type { BacklogItem } from '../types.ts';
import { isDropped } from './state.ts';

/** A run that changes the card's phase: an author's or fixer's (kind author), or an old row with no kind. A researcher's, a helper's or a storyteller's does not: a lookup is not the work (a live helper on a built card still holds it in Agent checks, row 3c). */
export const isWorkRun = (run: Pick<LedgerAgent, 'kind'>): boolean =>
  !run.kind || run.kind === 'author';

/**
 * A failed run holds its card in Error unless it is a work run that a later work run replaced (the newest author or fixer run by
 * start time): a failed critic or storyteller always does. `agents` are the runs as shown (an acknowledged one reads as stopped).
 */
export function holdsError<T extends { state: string; kind?: LedgerAgent['kind'] }>(
  agents: T[],
  agent: T,
  startedMs: (one: T) => number,
): boolean {
  if (agent.state !== 'failed') {
    return false;
  }
  if (!isWorkRun(agent)) {
    return true;
  }
  const latest = agents
    .filter(isWorkRun)
    .reduce((best, one) => (startedMs(one) >= startedMs(best) ? one : best), agent);
  return latest === agent;
}

/** Whether a run is a research run (a lookup run: not a work run, so isWorkRun does not count it): by kind, or by role on an old row. */
export const isResearchRun = (run: Pick<LedgerAgent, 'kind' | 'role'>): boolean =>
  run.kind === 'research' || run.role === 'research';

/** One run's start time, for ordering (a run with none sorts first). */
const startedAt = (run: LedgerAgent): number => run.started?.getTime() ?? 0;

/** The runs of each card in one agents list, oldest first (built once per list: a build asks for every card). */
const runsByCard = new WeakMap<
  LedgerAgent[],
  { size: number; byCard: Map<string, LedgerAgent[]> }
>();

function runIndex(agents: LedgerAgent[]): Map<string, LedgerAgent[]> {
  const kept = runsByCard.get(agents);
  if (kept && kept.size === agents.length) {
    return kept.byCard;
  }
  const byCard = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap((agent) => [...(agent.earlier ?? []), agent])) {
    if (run.card) {
      const runs = byCard.get(run.card) ?? [];
      runs.push(run);
      byCard.set(run.card, runs);
    }
  }
  for (const runs of byCard.values()) {
    runs.sort((first, second) => startedAt(first) - startedAt(second));
  }
  runsByCard.set(agents, { size: agents.length, byCard });
  return byCard;
}

/**
 * Every run on the card, oldest first: the latest run of each agent and the runs before it, whose registered `card` is the
 * item's id. A run is as it stood when it ended, so a fix round's run is its own entry.
 */
export function runsOf(item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): LedgerAgent[] {
  return [...(runIndex(agents).get(item.id) ?? [])];
}

/**
 * The work run that accounts for a branch tip: one still going (running, at a plan or fixing, with a sign of life inside its
 * stale time; a parked or waiting one does not), or one that finished done with a commit that is the tip (a short sha counts
 * either way round). Null means the branch moved outside every run. The board's three "moved" rules and `recordFix` ask this
 * one question.
 */
export function coveringRun(runs: LedgerAgent[], tip: string, nowMs: number): LedgerAgent | null {
  const head = tip.toLowerCase();
  const covers = (run: LedgerAgent): boolean => {
    if (runIsWorking(run)) {
      return runIsWorkingLive(run, nowMs);
    }
    const commit = run.result?.commit?.toLowerCase() ?? '';
    return (
      run.state === 'done' &&
      commit.length >= 7 &&
      (head.startsWith(commit) || commit.startsWith(head))
    );
  };
  return [...runs].reverse().find((run) => isWorkRun(run) && covers(run)) ?? null;
}

/**
 * Why dropping the card would leave a live run on no card, or null when it would not: a run of the card (the latest of an agent
 * or one before it) that is still open is stranded, so the drop says to move it first (`backlog drop ID --into CARD`). Runs
 * that are all over strand nothing live (the board hides them with the dropped card), so such a card, an implicit one too,
 * drops bare.
 */
export function dropRunsProblem(
  item: Pick<BacklogItem, 'id'>,
  agents: LedgerAgent[],
): string | null {
  const open = runsOf(item, agents).filter(runIsOpen);
  if (!open.length) {
    return null;
  }
  const names = [...new Set(open.map((run) => run.name))].join(', ');
  return `${item.id} has ${open.length} open run${open.length === 1 ? '' : 's'} (${names}): dropping it would leave them on no card. Move them first: once-upon backlog drop ${item.id} --into CARD`;
}

/** The latest run of each agent on the card (a fix round replaces its author's first run), as it stood, oldest first: what the card shows. */
export function agentsOnCard(item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): LedgerAgent[] {
  const latest = new Map<string, LedgerAgent>();
  for (const run of runsOf(item, agents)) {
    latest.set(agentKey(run), run);
  }
  return [...latest.values()];
}

/**
 * Whether a run is a question its card has moved past: it waits (a question, not your story review) but a later run of the same
 * kind on the card finished `done`, so the card is not waiting on it (a critic's question is outlived by a later critic, an
 * author's by a later author: a later helper says nothing about an author's question). The run stays open in the ledger; only
 * the column ignores it. `runs` must be every run on the card (`runsOf`), not `agentsOnCard`'s latest per agent: the run that
 * outlived it is usually another agent's.
 */
export function isSupersededRun(run: LedgerAgent, runs: LedgerAgent[]): boolean {
  if (run.state !== 'waiting' || run.review) {
    return false;
  }
  const sameClass = (other: LedgerAgent) =>
    isWorkRun(run) ? isWorkRun(other) : other.kind === run.kind;
  return runs.some(
    (other) =>
      other !== run &&
      sameClass(other) &&
      other.state === 'done' &&
      startedAt(other) > startedAt(run),
  );
}

/**
 * Whether a work run names the card: then the card is read by its runs (`cardPhase`). A card no work run names is a started
 * or pending card, not a phase: a critic, a helper or a researcher alone does not say where the card is.
 */
export const namedByRuns = (item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): boolean =>
  runsOf(item, agents).some(isWorkRun);

/** Whether a card marked research has a research run: then the board reads the card by its runs too (row 1r, and the landed row 7). */
export const hasResearchRun = (
  item: Pick<BacklogItem, 'id' | 'research'>,
  agents: LedgerAgent[],
): boolean => !!item.research && runsOf(item, agents).some(isResearchRun);

/** The agent whose run drives the card's column, as that run stood: the latest work run on the card, or null when none names it. */
export function workAgent(
  item: Pick<BacklogItem, 'id'>,
  agents: LedgerAgent[],
): LedgerAgent | null {
  const work = runsOf(item, agents).filter(isWorkRun);
  return work.length ? work[work.length - 1] : null;
}

/** The keys of the agents whose latest run names a card that exists and is not dropped: the card shows them, so they have no card of their own. */
export function carriedKeys(items: BacklogItem[], agents: LedgerAgent[]): Set<string> {
  const live = new Set(items.filter((item) => !isDropped(item)).map((item) => item.id));
  return new Set(
    agents.filter((agent) => agent.card && live.has(agent.card)).map((agent) => agentKey(agent)),
  );
}

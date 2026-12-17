import { runIsOpen, runIsWorking, runIsWorkingLive } from '../../../records/agents/events.ts';
import { type LedgerAgent } from '../../../records/agents/ledger.ts';
import { agentKey } from '../claims.ts';
import type { BacklogItem } from '../types.ts';
import { isDropped } from './state.ts';

/** A run that changes the card's phase: an author's or fixer's (kind author), or an old row with no kind. A researcher's, a helper's or a storyteller's does not: a lookup is not the work (a live helper on a built card still holds it in Agent checks, row 3c). */
export const isWorkRun = (run: Pick<LedgerAgent, 'kind'>): boolean =>
  !run.kind || run.kind === 'author';

/** A failed run holds its card in Error unless a later work run replaced it; a failed critic or storyteller always does. */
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

export function runsOf(item: Pick<BacklogItem, 'id'>, agents: LedgerAgent[]): LedgerAgent[] {
  return [...(runIndex(agents).get(item.id) ?? [])];
}

/** Null means the branch moved outside every run; a short sha counts either way round. */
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

/** Null when no live run would be stranded: runs that are over strand nothing, so such a card drops bare. */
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

/** `runs` must be every run on the card, not each agent's latest: the run that outlived the question is usually another agent's. */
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

/** A critic, a helper or a researcher alone does not say where the card is. */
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

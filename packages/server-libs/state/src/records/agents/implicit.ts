/** No row stores an implicit card: it is read from the runs, and `backlog adopt` writes it into backlog.jsonl under the same id. */
import { isImplicitCard } from '@once-upon-a-diff/terms/ids';
import type { LedgerAgent } from './ledger.ts';

/** A title is the first line of the first run's task, cut at this many characters. */
const IMPLICIT_TITLE_MAX = 80;

export interface ImplicitCard {
  id: string;
  /** the first line of the first run's task */
  title: string;
  /** the first run's whole task, for the card's note when it is adopted */
  task: string;
  repo: string | null;
  /** the latest branch any run named: a later run fills one the first had none of */
  branch: string | null;
  /** the first run's launching session and name */
  sid: string;
  agent: string;
  /** when the first run started, as an ISO time */
  at: string;
  /** every run on the card, oldest first (an agent's earlier runs and its latest) */
  runs: LedgerAgent[];
}

const startedAt = (run: LedgerAgent): number => run.started?.getTime() ?? 0;

/** The first line of a task, cut to a title. */
export function implicitTitle(task: string | null | undefined): string {
  const line =
    (task ?? '')
      .split('\n')
      .find((one) => one.trim())
      ?.trim() ?? '';
  return line.length > IMPLICIT_TITLE_MAX
    ? `${line.slice(0, IMPLICIT_TITLE_MAX).trimEnd()}...`
    : line;
}

/** The implicit cards the agents' runs make, in the order their first runs started. */
export function implicitCards(agents: LedgerAgent[]): ImplicitCard[] {
  const byId = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap((agent) => [...(agent.earlier ?? []), agent])) {
    if (run.card && isImplicitCard(run.card)) {
      byId.set(run.card, [...(byId.get(run.card) ?? []), run]);
    }
  }
  return [...byId.entries()]
    .map(([id, found]) => {
      const runs = found.sort((first, second) => startedAt(first) - startedAt(second));
      const first = runs[0];
      return {
        id,
        title: implicitTitle(first.task) || first.name,
        task: first.task ?? '',
        repo: runs.find((run) => run.repo)?.repo ?? null,
        branch: [...runs].reverse().find((run) => run.branch)?.branch ?? null,
        sid: first.sid,
        agent: first.name,
        at: first.started?.toISOString() ?? '',
        runs,
      };
    })
    .sort((first, second) => startedAt(first.runs[0]) - startedAt(second.runs[0]));
}

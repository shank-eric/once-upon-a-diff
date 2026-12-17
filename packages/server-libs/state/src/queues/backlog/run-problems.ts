import { sameRepo } from '@once-upon-a-diff/terms/ids';
import { runIsOpen, runIsStale } from '../../records/agents/events.ts';
import { lastActivity, type LedgerAgent } from '../../records/agents/ledger.ts';
import { agentKey } from './claims.ts';
import type { BacklogItem } from './types.ts';
import { isClosed, isDropped, isListed, isSomeday } from './cards/state.ts';
import { runsOf, workAgent } from './cards/runs.ts';

/** `known` is every stored card, `items` the listed ones; a run on a stored agent, session, PR or story card is checked no further. */
export function cardRunProblems(
  items: BacklogItem[],
  agents: LedgerAgent[],
  nowMs: number,
  known: ReadonlySet<string> = new Set(items.map((item) => item.id)),
): string[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const runs = agents.flatMap((agent) => [...(agent.earlier ?? []), agent]);
  return [
    ...runs.flatMap((run) =>
      runJoinProblems(run, run.card ? byId.get(run.card) : undefined, known),
    ),
    ...agents.flatMap((agent) => silentProblems(agent, nowMs)),
    ...items.flatMap((item) => twoAuthorProblems(item, agents)),
  ];
}

/** The joins of one run to its card that do not hold: a missing or dropped card, a typed repo or branch that is not the card's, a finish naming another card. */
function runJoinProblems(
  run: LedgerAgent,
  item: BacklogItem | undefined,
  known: ReadonlySet<string>,
): string[] {
  const label = `${agentKey(run)}${run.run ? ` ${run.run}` : ''}`;
  if (run.card && !item && known.has(run.card)) {
    return [];
  }
  if (run.card && (!item || isDropped(item))) {
    return [`${label} names ${run.card}, which ${item ? 'was dropped' : 'is not a card'}`];
  }
  if (!item) {
    return [];
  }
  return [
    typedRepoProblem(run, item, label),
    typedBranchProblem(run, item, label),
    finishProblem(run, label),
  ].flatMap((problem) => problem ?? []);
}

function typedRepoProblem(run: LedgerAgent, item: BacklogItem, label: string): string | null {
  return run.repo && item.repo && !sameRepo(run.repo, item.repo)
    ? `${label} typed repo ${run.repo}, its card ${item.id} is on ${item.repo}`
    : null;
}

// only an open run follows a rename (`backlog branch` moves those): a finished run's branch is the one it worked on
function typedBranchProblem(run: LedgerAgent, item: BacklogItem, label: string): string | null {
  return runIsOpen(run) && run.branch && item.branch && run.branch !== item.branch
    ? `${label} typed branch ${run.branch}, its card ${item.id} is on ${item.branch}`
    : null;
}

function finishProblem(run: LedgerAgent, label: string): string | null {
  return run.result?.card && run.result.card !== run.card
    ? `${label} finished naming ${run.result.card}, but it started on ${run.card}`
    : null;
}

/** Whether a card is being worked: started, or a work run on it is open. */
const isWorked = (item: BacklogItem, agents: LedgerAgent[]): boolean => {
  const run = workAgent(item, agents);
  return item.state === 'started' || (!!run && runIsOpen(run));
};

/** A run still open with no sign of life inside its kind's limit (24 hours; a working storyteller's 1). */
function silentProblems(agent: LedgerAgent, nowMs: number): string[] {
  return runIsOpen(agent) && runIsStale(agent, nowMs)
    ? [`${agentKey(agent)} is open and silent past its limit`]
    : [];
}

/** A card with two open author runs at once. */
function twoAuthorProblems(item: BacklogItem, agents: LedgerAgent[]): string[] {
  const open = agents.filter(
    (agent) => agent.card === item.id && agent.kind === 'author' && runIsOpen(agent),
  );
  return open.length > 1
    ? [`${item.id} has ${open.length} open author runs (${open.map(agentKey).join(', ')})`]
    : [];
}

export function cardBranchProblems(items: BacklogItem[], agents: LedgerAgent[] = []): string[] {
  return items
    .filter((item) => !isClosed(item) && !isSomeday(item) && !item.branch && isWorked(item, agents))
    .map((item) => `${item.id} has no branch (worked): backlog branch ${item.id} <branch>`);
}

/** A backlog card added after the agent card's work ended, on a reused branch name, is its own; nothing is merged here. */
export function duplicateCardProblems(
  items: BacklogItem[],
  agents: LedgerAgent[],
  stored: BacklogItem[] = items,
): string[] {
  const taken = new Set<string>();
  const problems: string[] = [];
  const twins = items.filter(
    (item) =>
      !isClosed(item) && !!item.branch && !isSomeday(item) && runsOf(item, agents).length === 0,
  );
  for (const card of stored) {
    const listed = isListed(card);
    const runs = listed || isDropped(card) ? [] : runsOf(card, agents);
    if (!runs.length) {
      continue;
    }
    const open = runs.some(runIsOpen);
    const lastEnd = Math.max(...runs.map((run) => lastActivity(run)?.getTime() ?? 0));
    const twin = twins.find(
      (item) =>
        !taken.has(item.id) &&
        (open || Date.parse(item.added_at) <= lastEnd) &&
        runs.some(
          (run) =>
            (run.result?.branch ?? run.branch) === item.branch &&
            (item.repo ? sameRepo(run.repo, item.repo) : !run.repo),
        ),
    );
    if (twin) {
      taken.add(twin.id);
      problems.push(
        `${twin.id} and ${card.id} are one piece of work on ${twin.branch}: once-upon backlog drop ${twin.id} --into ${card.id}`,
      );
    }
  }
  return problems;
}

/** Finishing a run: its result, checked against git and the card, and the finish row. */
import { BACKLOG_ID_RE, CARD_BRANCH_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { SHA_RE } from '@once-upon-a-diff/terms/text';
import { isImplicitCard } from '@once-upon-a-diff/terms/ids';
import { END_STATES, isEndState } from '@once-upon-a-diff/contracts/files/agent-states';
import { isCritic } from '../ledger.ts';
import { type AgentResult } from '../agent-types.ts';
import { runIsLive, runIsOpen } from '../events.ts';
import { madeOnBranch, uncommittedWorktree } from '../made.ts';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import { checkAgainstGit } from './finish-git.ts';
import { cardFacts } from './start-card.ts';
import type { FinishInput, RegistryCore } from './types.ts';

/** Ends the run. Finishing a run that is already over is refused: a fix round is a new run (`agent start`). */
export function finish(
  registry: RegistryCore,
  name: string,
  input: FinishInput = {},
  warn?: (text: string) => void,
): LedgerAgent {
  const state = input.state ?? 'done';
  if (!isEndState(state)) {
    throw new Error(`the state must be one of ${END_STATES.join(', ')}`);
  }
  const agent = runToFinish(registry, name, input, warn);
  requireCriticFindings(registry, agent, state, input);
  const result = finishResult(registry, agent, input, { state, warn });
  const uncommitted = state === 'done' ? warnUncommitted(agent, result, input, warn) : null;
  input.beforeFinish?.(agent, result);
  return registry.append({
    ...registry.base('finish', name, agent.sid, input),
    run: agent.run ?? undefined,
    state,
    outcome: clean(input.outcome, 'the outcome') || null,
    result: Object.keys(result).length ? result : null,
    uncommitted,
    findings: count(input.findings, 'the findings count'),
    notes: clean(input.notes, 'the notes path', 500) || null,
  });
}

/** A critic on a card finishes `done` with its findings count: a null count reads as a pass (0 is fine). */
function requireCriticFindings(
  registry: RegistryCore,
  agent: LedgerAgent,
  state: string,
  input: FinishInput,
): void {
  const criticOnCard = registry.cards && isCritic(agent) && agent.card;
  if (criticOnCard && state === 'done' && count(input.findings, 'the findings count') === null) {
    throw new Error(
      'a critic finishes with its findings count: --findings N (0 if it found none). Without one the card would read as passed',
    );
  }
}

/** An author done with no commit and changes left in its worktree: warns, and says `true` so the row records it once (a planner made none to hold). */
function warnUncommitted(
  agent: LedgerAgent,
  result: AgentResult,
  input: FinishInput,
  warn?: (text: string) => void,
): true | null {
  if (agent.kind !== 'author' || agent.state === 'plan' || result.commit || input.noCommit) {
    return null;
  }
  const dir = uncommittedWorktree(agent);
  if (!dir) {
    return null;
  }
  warn?.(
    `once-upon: ${agent.name} left uncommitted changes in ${dir}: commit them before the finish`,
  );
  return true;
}

/** The session a finish is for: the one typed, else the caller's own when it has a run of the name, else (refusing several live ones) none. */
export function finishSession(
  registry: RegistryCore,
  name: string,
  input: FinishInput,
  ofName: LedgerAgent[],
): string | null {
  const wanted = optional(input.sid, 'the session id', SID_RE);
  const prefer = wanted || input.run ? null : optional(input.prefer, 'the session id', SID_RE);
  // without --sid, the caller's own session's runs when it has any (stale or not): another session's run of the name is
  // never its to end, and `open()` is told so it cannot fall through to one
  if (prefer && ofName.some((one) => one.sid === prefer)) {
    return prefer;
  }
  if (!wanted && !input.run) {
    // none of the caller's own: refuse when several sessions have a live run (open and not stale, as `open()` counts them)
    const nowMs = (input.at ?? new Date()).getTime();
    const live = new Set(ofName.filter((one) => runIsLive(one, nowMs)).map((one) => one.sid));
    if (live.size > 1) {
      throw new Error(
        `${name} has open runs in more than one session (${[...live].join(', ')}) and this session is not one of them: pass --sid to say which to finish`,
      );
    }
  }
  return wanted;
}

/** The run a finish ends: an open one, or the hook's auto-finished one the agent's own finish replaces. */
export function runToFinish(
  registry: RegistryCore,
  name: string,
  input: FinishInput,
  warn?: (text: string) => void,
): LedgerAgent {
  const ofName = registry.agents().filter((one) => one.name === name);
  const wanted = finishSession(registry, name, input, ofName);
  const named = ofName.filter((one) => !wanted || one.sid === wanted);
  // the agent's own finish replaces the hook's (`agent auto-finish`): the stop was not the end after all, or the agent finishes late
  const autoFinished =
    input.by === 'auto-finish'
      ? undefined
      : named.find((one) => one.autoFinished && (!input.run || one.run === input.run));
  if (named.length && !named.some(runIsOpen) && !autoFinished) {
    throw new Error(
      `${name} has already finished, so this finish (and any --commit on it) was not recorded: run \`agent start\` for a new run (a fix round is one), then finish that. If you were resumed to continue this work, \`agent start ${name} --resume\` keeps its card`,
    );
  }
  return autoFinished && !named.some(runIsOpen)
    ? autoFinished
    : registry.open(name, { ...input, sid: wanted }, warn);
}

/** Whether an agent made the card for its run (an `ic_` id, or a start with no card stored one). */
export function agentMadeCard(registry: RegistryCore, id: string): boolean {
  return isImplicitCard(id) || !!cardFacts(registry, id)?.agentMade;
}

/** What the finish records of the work: what was typed, corrected by git for an author, else what its branch gained. */
export function finishResult(
  registry: RegistryCore,
  agent: LedgerAgent,
  input: FinishInput,
  { state, warn }: { state: string; warn?: (text: string) => void },
): AgentResult {
  const result = typedResult(registry, agent, input, warn);
  const author = state === 'done' && agent.kind === 'author' && !input.noCommit;
  if (author) {
    checkAgainstGit(registry, agent, result, warn);
    // none given: what an author's registered branch gained since the run started. A run that failed or was stopped made
    // nothing to point at, and a helper, critic or researcher never takes an author's commit
    if (!Object.keys(result).length) {
      Object.assign(result, madeOnBranch(agent));
    }
    // the branch did not move since a waiting hand-back held its tip (or it is gone): the held commit stands
    if (!result.commit && agent.heldCommit && agent.branch) {
      Object.assign(result, { commit: agent.heldCommit, branch: agent.branch });
    }
  }
  return result;
}

/** The result the caller typed (commit, PR, branch, card), with a warning for a card that is not the run's. */
export function typedResult(
  registry: RegistryCore,
  agent: LedgerAgent,
  input: FinishInput,
  warn?: (text: string) => void,
): AgentResult {
  const given = input.result ?? {};
  const commit = optional(given.commit, 'the commit', SHA_RE);
  const pr = count(given.pr, 'the PR number');
  const branch = optional(given.branch, 'the branch', CARD_BRANCH_RE);
  const card = optional(given.card, 'the card', BACKLOG_ID_RE);
  warnOtherCard(registry, agent, card, warn);
  return Object.fromEntries(
    Object.entries({ commit, pr, branch, card }).filter(([, value]) => value),
  ) as AgentResult;
}

function warnOtherCard(
  registry: RegistryCore,
  agent: LedgerAgent,
  card: string | null | undefined,
  warn?: (text: string) => void,
): void {
  if (!card) {
    return;
  }
  // a run that started on a card finishes on it. One that started with none, or on a card an agent made for it (ADR-27, ADR-29),
  // may name its card here, and nothing is said.
  if (agent.card && !agentMadeCard(registry, agent.card) && card !== agent.card) {
    warn?.(`once-upon: --card ${card} is not the card ${agent.name} started on (${agent.card})`);
  } else if (registry.cards && !cardFacts(registry, card)) {
    warn?.(`once-upon: --card ${card} is not a backlog card`);
  }
}

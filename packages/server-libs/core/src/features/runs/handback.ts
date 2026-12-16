/*
 * An agent's hand-back: `once-upon handback NAME`. Done (the default) records what the run made without the agent typing it:
 * the run's branch tip, read from `refs/heads/<branch>` in the run's checkout (a branch's ref is the same from every worktree; the
 * run's cwd is the main checkout, whose HEAD is never the author's), the branch and the card. A planner or a capped author with
 * no commit of its own records the card alone. Waiting, plan and review move the run's state; a waiting author's hand-back
 * also holds its branch tip (heldCommit) when the branch moved, a plan or review one holds nothing. The caller runs
 * carry-approval on what comes back, as `agent finish` does (core's features never import each other).
 */
import { commitLog, mergeBase } from '@once-upon-a-diff/adapters/git';
import { madeAboveBase } from '@once-upon-a-diff/state/records/agents/made';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { AgentResult } from '@once-upon-a-diff/state/records/agents/agent-types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { isImplicitCard } from '@once-upon-a-diff/terms/ids';
import { defaultBranch } from './checkout.ts';
import { linkStory, teachCard } from './finish-run.ts';
import { runRegistry, type MirrorMode } from './registry.ts';

export interface HandbackInput {
  /** done (the default), failed or stopped end the run; waiting, plan or review move it */
  state?: string | null;
  outcome?: string | null;
  findings?: string | null;
  /** the run's session when the caller names it; else the caller's own, else the one session with an open run of the name */
  sid?: string | null;
  prefer?: string | null;
  /** the planner's hand-back: state plan, outcome "plan written" */
  plan?: boolean;
  /** an author that finishes with no commit of its own (a capped one) records the card only */
  noCommit?: boolean;
}

export interface HandedBack {
  run: LedgerAgent;
  ended: boolean;
  warnings: string[];
}

const MOVES = ['waiting', 'plan', 'review'];

/** The session whose run of this name the hand-back is about: the named one, the caller's own, or the only one with an open run. */
function sessionOf(runs: LedgerAgent[], input: HandbackInput): string | undefined {
  if (input.sid) {
    return input.sid;
  }
  if (input.prefer && runs.some((one) => one.sid === input.prefer)) {
    return input.prefer;
  }
  const open = [...new Set(runs.filter(runIsOpen).map((one) => one.sid))];
  return open.length === 1 ? open[0] : undefined;
}

type Warn = (line: string) => void;

function moveRun(
  { home, registry, runs, sid, input }: Handing,
  name: string,
  state: string,
  warn: Warn,
): LedgerAgent {
  const outcome = outcomeOf(input);
  if (!outcome) {
    throw new Error(`--state ${state} needs --outcome TEXT (the question, or the story id)`);
  }
  // a waiting author that built a commit holds it, so a finish (or the board's) keeps it; a question before any code holds none
  const open = openRunOf(runs, sid);
  const held = state === 'waiting' && open?.kind === 'author' ? madeAboveBase(open) : null;
  const moved = registry.state(
    name,
    {
      state: state as 'waiting',
      outcome,
      findings: input.findings,
      sid,
      prefer: input.prefer,
      result: held,
    },
    warn,
  );
  linkStory(home, moved, outcome);
  return moved;
}

function commitResult(run: LedgerAgent, branch: string, name: string, warn: Warn): AgentResult {
  // a branch fast-forwarded into main (or gone) shows no commit above base: the commit a waiting hand-back held stands
  const made = madeAboveBase(run) ?? (run.heldCommit ? { commit: run.heldCommit, branch } : null);
  if (!made?.commit) {
    warn(
      `once-upon: ${branch} has no commit of its own since ${name} started: finishing with the card only`,
    );
    return {};
  }
  warnIfNotOne(run.cwd ?? '', branch, made.commit, warn);
  return made;
}

function authorResult(
  run: LedgerAgent,
  name: string,
  input: HandbackInput,
  warn: Warn,
): AgentResult {
  const card = run.card && !isImplicitCard(run.card) ? run.card : null;
  const result: AgentResult = card ? { card } : {};
  // a planner (its last state was plan) and an author told --no-commit made no commit to record
  if (run.state === 'plan' || input.noCommit || !run.branch) {
    return result;
  }
  return Object.assign(result, commitResult(run, run.branch, name, warn));
}

interface Handing {
  home: string;
  registry: ReturnType<typeof runRegistry>;
  runs: LedgerAgent[];
  sid: string | undefined;
  input: HandbackInput;
}

const outcomeOf = (input: HandbackInput) => input.outcome || (input.plan ? 'plan written' : null);

const openRunOf = (runs: LedgerAgent[], sid: string | undefined) =>
  runs.filter((one) => !sid || one.sid === sid).find(runIsOpen);

const isAuthorDone = (run: LedgerAgent | undefined, state: string): run is LedgerAgent =>
  !!run && state === 'done' && run.kind === 'author';

export function handbackRun(
  home: string,
  name: string,
  input: HandbackInput = {},
  options: { mirror?: MirrorMode; warn?: Warn } = {},
): HandedBack {
  const registry = runRegistry(home, options.mirror);
  const warnings: string[] = [];
  const warn = (line: string) => {
    warnings.push(line);
    options.warn?.(line);
  };
  const runs = registry.agents().filter((one) => one.name === name);
  const sid = sessionOf(runs, input);
  const state = input.plan ? 'plan' : (input.state ?? 'done');
  if (MOVES.includes(state)) {
    const moved = moveRun({ home, registry, runs, sid, input }, name, state, warn);
    return { run: moved, ended: false, warnings };
  }
  const outcome = outcomeOf(input);
  const run = openRunOf(runs, sid);
  const result = isAuthorDone(run, state) ? authorResult(run, name, input, warn) : {};
  const finished = registry.finish(
    name,
    {
      state: state as 'done',
      outcome,
      result,
      findings: input.findings,
      noCommit: input.noCommit,
      beforeFinish: teachCard(home, name, outcome, state),
      sid,
      prefer: input.prefer,
    },
    warn,
  );
  return { run: finished, ended: true, warnings };
}

/** The one-commit rule: a branch handed back is one commit above the default branch. Only a warning: a capped author hands back what it has. */
function warnIfNotOne(
  cwd: string,
  branch: string,
  tip: string,
  warn: (line: string) => void,
): void {
  try {
    const base = defaultBranch(cwd);
    const count = commitLog(cwd, [`${mergeBase(cwd, `refs/heads/${base}`, tip)}..${tip}`]).length;
    if (count !== 1) {
      warn(
        `once-upon: ${branch} has ${count} commits above ${base}: the rule is one commit, amended`,
      );
    }
  } catch {
    /* no default branch to count from: nothing to say */
  }
}

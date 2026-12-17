/** Starting a run: the checks on its name, kind and card, and the start row. */
import { AGENT_NAME_RE, CARD_BRANCH_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { agentId } from '@once-upon-a-diff/terms/ids';
import { newRunId } from '@once-upon-a-diff/foundation/new-ids';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { AGENT_KINDS, type AgentKind } from '../agent-types.ts';
import { canonicalKind, runIsOpen } from '../events.ts';
import { branchTip } from '../made.ts';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import type { StartInput, RegistryCore } from './types.ts';
import { cardFor, startCard, type StartGiven, type StartWho } from './start-card.ts';

/** An editor's slots when it registers with none: the editor skill's own default. */
export const DEFAULT_SLOTS = 3;

function startGiven(input: StartInput, name: string): StartGiven {
  const pr = count(input.pr, 'the PR number');
  const repo = optional(input.repo, 'the repo', REPO_RE);
  const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
  const typedLane = input.lane?.trim() || null;
  const replaces = optional(input.replaces, 'the replaced run', AGENT_NAME_RE);
  if (replaces === name) {
    throw new Error('--replaces names an earlier run: it cannot be this run');
  }
  const cwd = clean(input.cwd, 'the cwd', 500) || null;
  return { pr, repo, branch, typedLane, replaces, cwd };
}

/** False for an input the start would refuse: nothing is made for it. */
export function wouldMint(registry: RegistryCore, input: StartInput): boolean {
  try {
    const name = optional(input.name, 'the name', AGENT_NAME_RE);
    const sid = optional(input.sid, 'the session id', SID_RE);
    const earlier = registry.agents().find((one) => one.sid === sid && one.name === name);
    const kind = canonicalKind(input.kind ?? earlier?.kind);
    // a resume never makes a card: it stays on the earlier one, or is refused
    if (input.resume) {
      return false;
    }
    // no card store, or a start missing what it is registered by: refused, so nothing is made
    if (!registry.cards || !name || !sid || !kind) {
      return false;
    }
    return cardFor(registry, input, earlier, kind).mints;
  } catch {
    return false;
  }
}

/** Registers a run. The checks and the append are one step under the log's lock: two starts at once see each other (one open author per card). */
export function start(
  registry: RegistryCore,
  input: StartInput,
  warn?: (text: string) => void,
): { id: string; run: string; card: string | null } {
  return withLock(registry.file, () =>
    startLocked(registry, withResumedRole(registry, input), warn),
  );
}

export function startLocked(
  registry: RegistryCore,
  input: StartInput,
  warn?: (text: string) => void,
): { id: string; run: string; card: string | null } {
  const who = startWho(registry, input);
  const run = newRunId();
  const given = startGiven(input, who.name);
  const joined = startCard({ registry, input, who, given });
  warnLaneIgnored(given, warn);
  const { cardId, repo, branch, pr, standing } = joined;
  const { name, sid, kind, task, slots, earlier } = who;
  registry.append({
    ...registry.base('start', name, sid, input),
    session: clean(input.session, 'the session', 100) || null,
    ...(input.claudePid ? { claudePid: input.claudePid } : {}),
    run,
    kind,
    standing,
    ...fixFlags(input),
    task,
    model: clean(input.model, 'the model', 60) || null,
    effort: clean(input.effort, 'the effort', 30) || null,
    repo,
    branch,
    tip: branchTip(given.cwd, branch, repo),
    pr: pr || null,
    cwd: given.cwd,
    card: cardId,
    ...(given.replaces ? { replaces: given.replaces } : {}),
    ...(input.role ? { role: input.role } : {}),
    notes: clean(input.notes, 'the notes path', 500) || null,
    ...slotsField(kind, slots, earlier),
  });
  return { id: agentId(sid, name), run, card: cardId };
}

function warnLaneIgnored(given: StartGiven, warn?: (text: string) => void): void {
  if (given.typedLane) {
    warn?.('once-upon: --lane is ignored: a run’s lane is its repo’s');
  }
}

/** The flags a start row carries only when set: a deploy fix, a conflict fix, a rebase. */
function fixFlags(input: StartInput): { deploy_fix?: true; conflict_fix?: true; rebase?: true } {
  return {
    ...(input.deployFix ? { deploy_fix: true } : {}),
    ...(input.conflictFix ? { conflict_fix: true } : {}),
    ...(input.rebase ? { rebase: true } : {}),
  };
}

/** An editor's slots; a restart that leaves --slots out keeps the editor's earlier slots. */
function slotsField(
  kind: AgentKind,
  slots: number | null,
  earlier: LedgerAgent | undefined,
): { slots?: number } {
  return kind === 'editor' ? { slots: slots ?? earlier?.slots ?? DEFAULT_SLOTS } : {};
}

/** Who is starting: the name, the session, the kind (a restart of the same sid:name keeps what the earlier run was registered as), the task and the slots. */
export function startWho(registry: RegistryCore, input: StartInput): StartWho {
  const name = optional(input.name, 'the name', AGENT_NAME_RE);
  if (!name) {
    throw new Error('a name is needed');
  }
  const sid = optional(input.sid, 'the session id', SID_RE);
  if (!sid) {
    throw new Error('a session id is needed (--sid SID8, or run it from a Claude session)');
  }
  // a restart of the same sid:name keeps what the earlier run was registered as, so a resumed standing agent stays standing
  const earlier = registry.agents().find((one) => one.sid === sid && one.name === name);
  checkResume(registry, input, earlier, { name, sid });
  const kind = canonicalKind(input.kind ?? earlier?.kind);
  if (!kind) {
    throw new Error(
      `the kind must be one of ${AGENT_KINDS.join(', ')} (builder and reviewer still work)`,
    );
  }
  const task = startTask(input, earlier);
  return { name, sid, earlier, kind, task, slots: startSlots(input, kind) };
}

function startTask(input: StartInput, earlier: LedgerAgent | undefined): string {
  const task = clean(input.task, 'the task') || (input.resume ? (earlier?.task ?? '') : '');
  if (!task) {
    throw new Error('a task is needed (--task TEXT)');
  }
  return task;
}

function startSlots(input: StartInput, kind: AgentKind): number | null {
  let slots: number | null;
  try {
    slots = count(input.slots, 'the slots', 99);
  } catch {
    throw new Error('the slots must be a whole number from 0 to 99');
  }
  if (slots !== null && kind !== 'editor') {
    throw new Error('--slots is for an editor (once-upon editor start --slots N), 0 to 99');
  }
  return slots;
}

/** A resume needs a finished earlier run of the same sid:name (an open one is carried on with `agent state`), a card to stay on, and no --new-card (which says the opposite). */
export function checkResume(
  registry: RegistryCore,
  input: StartInput,
  earlier: LedgerAgent | undefined,
  who: { name: string; sid: string },
): void {
  const { name, sid } = who;
  if (!input.resume) {
    return;
  }
  if (!earlier) {
    throw new Error(
      `no earlier run of ${name} in session ${sid} to resume: start it with a task (a resume finds only this session's run of that name)`,
    );
  }
  if (runIsOpen(earlier)) {
    throw new Error(
      `${name} is still open (${earlier.state}): a start would end that run as stopped and begin another. Use \`agent state ${name} --state running\` to carry on with the same run`,
    );
  }
  if (input.newCard) {
    throw new Error('--resume stays on the earlier run’s card, so --new-card is not taken');
  }
  if (!earlier.card && !input.card) {
    throw new Error(`the earlier run of ${name} has no card to resume on: pass --card ID`);
  }
}

/** A resume carries the earlier run's role, as it carries its kind. */
export function withResumedRole(registry: RegistryCore, input: StartInput): StartInput {
  if (!input.resume || input.role) {
    return input;
  }
  const name = optional(input.name, 'the name', AGENT_NAME_RE);
  const sid = optional(input.sid, 'the session id', SID_RE);
  const role = registry.agents().find((one) => one.sid === sid && one.name === name)?.role;
  return role ? { ...input, role } : input;
}

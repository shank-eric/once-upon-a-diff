/** Starting a run: the checks on its name, kind and card, and the start row. */
import {
  BACKLOG_ID_RE,
  AGENT_NAME_RE,
  CARD_BRANCH_RE,
  SID_RE,
} from '@once-upon-a-diff/terms/patterns';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { agentId } from '@once-upon-a-diff/terms/ids';
import { newRunId } from '@once-upon-a-diff/foundation/new-ids';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { AGENT_KINDS, type AgentKind } from '../agent-types.ts';
import { canonicalKind, runIsOpen, runIsWorkingLive } from '../events.ts';
import { branchTip } from '../made.ts';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import type { StartInput, RunCardFacts, RegistryCore } from './types.ts';

/** An editor's slots when it registers with none: the editor skill's own default. */
export const DEFAULT_SLOTS = 3;

/**
 * Whether a start with no card to carry over makes one (ADR-27, ADR-29): a critic, a storyteller and an editor work on cards that
 * exist, a fixer too, and a standing agent is no work. The one rule: startRun stores a card by it, and the caller that stores the card first asks it.
 */
export const mintsCard = (run: {
  cardId: string | null;
  standing: boolean;
  kind: string;
  role?: string | null;
}): boolean =>
  !run.cardId &&
  !run.standing &&
  !['critic', 'storyteller', 'editor'].includes(run.kind) &&
  !['critic', 'fixer', 'storyteller'].includes(run.role ?? '');

/**
 * The flags typed beside a card that the card already answers (ADR-25, the flip): its repo, its branch, a PR when it has a
 * branch, and any lane (a lane tag is read by nothing). A card with no repo or branch yet keeps the typed one, which the stamp
 * and the commit check need. The CLI adds `--kind`, which only it can tell from a role.
 */
export function flagsBesideCard(
  card: Pick<RunCardFacts, 'repo' | 'branch'>,
  typed: { repo?: string | null; branch?: string | null; pr?: unknown; lane?: string | null },
): string[] {
  return [
    typed.repo && card.repo ? '--repo' : '',
    typed.branch && card.branch ? '--branch' : '',
    typed.pr && card.branch ? '--pr' : '',
    typed.lane ? '--lane' : '',
  ].filter(Boolean);
}

/** The refusal for those flags: what a run on a card takes from the card. */
export const flagsBesideCardError = (flags: string[]): Error =>
  new Error(
    `${flags.join(', ')} ${flags.length > 1 ? 'are' : 'is'} not taken with --card: the card gives the run its repo and branch, and --role says what it does. Drop ${flags.length > 1 ? 'them' : 'it'} (--role author|fixer|critic|storyteller|helper|research; once-upon backlog branch <id> <name> changes the card's branch)`,
  );

/** What a start types beside its name and kind, checked and cleaned. */
interface StartGiven {
  pr: number | null;
  repo: string | null;
  branch: string | null;
  typedLane: string | null;
  replaces: string | null;
  cwd: string | null;
}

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

/**
 * The card an id names, as a run on it needs it: the stored card with that id (any id; it can be dropped or landed, and then
 * takes no runs). Null when none stores it, so a made-up or not yet backfilled `ic_` id is refused.
 */
export function cardFacts(registry: RegistryCore, id: string): RunCardFacts | null {
  return registry.cards?.(id) ?? null;
}

/**
 * The card a start names or carries over, and whether it makes one: a restart of the same sid:name (a fix round) stays on the
 * earlier run's card, as the kind does, while that card is open.
 */
export function cardFor(
  registry: RegistryCore,
  input: StartInput,
  earlier: LedgerAgent | undefined,
  kind: string,
): { cardId: string | null; standing: boolean; mints: boolean } {
  let cardId = optional(input.card, 'the card', BACKLOG_ID_RE);
  const stillOpen = (card: string) => !registry.cards || cardFacts(registry, card)?.closed === null;
  // a resume stays on the earlier card even when it has closed: joinCard then refuses it, where a restart would mint another
  const carriesEarlierCard = (card: string | null | undefined): card is string =>
    !!card && !cardId && !input.newCard && (!!input.resume || stillOpen(card));
  if (carriesEarlierCard(earlier?.card)) {
    cardId = earlier.card;
  }
  const standing = input.standing ?? earlier?.standing === true;
  return { cardId, standing, mints: mintsCard({ cardId, standing, kind, role: input.role }) };
}

/**
 * Whether `start(input)` would make a card for this run (and so the caller stores it first). False for an input the start
 * would refuse: nothing is made for it.
 */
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
  const joined = startCard(registry, input, who, given);
  if (given.typedLane) {
    warn?.('once-upon: --lane is ignored: a run’s lane is its repo’s');
  }
  const { cardId, repo, branch, pr, standing } = joined;
  const { name, sid, kind, task, slots, earlier } = who;
  registry.append({
    ...registry.base('start', name, sid, input),
    session: clean(input.session, 'the session', 100) || null,
    ...(input.claudePid ? { claudePid: input.claudePid } : {}),
    run,
    kind,
    standing,
    ...(input.deployFix ? { deploy_fix: true } : {}),
    ...(input.conflictFix ? { conflict_fix: true } : {}),
    ...(input.rebase ? { rebase: true } : {}),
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
    // a restart that leaves --slots out keeps the editor's earlier slots
    ...(kind === 'editor' ? { slots: slots ?? earlier?.slots ?? DEFAULT_SLOTS } : {}),
  });
  return { id: agentId(sid, name), run, card: cardId };
}

/** Who is starting: the name, the session, the kind (a restart of the same sid:name keeps what the earlier run was registered as), the task and the slots. */
export function startWho(registry: RegistryCore, input: StartInput) {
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
  checkResume(registry, input, earlier, name, sid);
  const kind = canonicalKind(input.kind ?? earlier?.kind);
  if (!kind) {
    throw new Error(
      `the kind must be one of ${AGENT_KINDS.join(', ')} (builder and reviewer still work)`,
    );
  }
  const task = clean(input.task, 'the task') || (input.resume ? (earlier?.task ?? '') : '');
  if (!task) {
    throw new Error('a task is needed (--task TEXT)');
  }
  const slots = count(input.slots, 'the slots', 99);
  if (slots !== null && (kind !== 'editor' || slots < 1)) {
    throw new Error('--slots is for an editor (once-upon editor start --slots N), 1 to 99');
  }
  return { name, sid, earlier, kind, task, slots };
}

/** A resume needs a finished earlier run of the same sid:name (an open one is carried on with `agent state`), a card to stay on, and no --new-card (which says the opposite). */
export function checkResume(
  registry: RegistryCore,
  input: StartInput,
  earlier: LedgerAgent | undefined,
  name: string,
  sid: string,
): void {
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

/**
 * The card the run starts on, and the repo, branch and PR it takes from it. A card the run joins has the last word on repo
 * and branch; a run that mints its own card is checked for the shape that needs one.
 */
export function startCard(
  registry: RegistryCore,
  input: StartInput,
  who: ReturnType<typeof startWho>,
  given: StartGiven,
) {
  const { name, sid, earlier, kind } = who;
  const { cardId: carried, standing, mints: wouldMint } = cardFor(registry, input, earlier, kind);
  const mints = !!registry.cards && wouldMint;
  const cardId = cardIdFor({ registry, input, kind, branch: given.branch, carried, mints });
  // a card the caller stored for this start has no runs, unless a start that joined it got in first: two authors on one card
  // are the same refusal there
  if (mints && cardId && kind === 'author') {
    refuseSecondAuthor(registry, cardId, sid, name, input.at);
  }
  const { repo, branch, pr } =
    registry.cards && cardId && !mints
      ? joinCard(registry, input, who, cardId, given)
      : { repo: given.repo, branch: given.branch, pr: given.pr };
  return { cardId, standing, repo, branch, pr };
}

/** What `cardIdFor` reads: the registry, the start input, and what the start already settled about the branch and card. */
export interface CardIdForOptions {
  registry: RegistryCore;
  input: StartInput;
  kind: AgentKind;
  branch: string | null;
  carried: string | null;
  mints: boolean;
}

/** The id the run's card has, refusing a shape that needs a card or a branch and has neither. */
export function cardIdFor({
  registry,
  input,
  kind,
  branch,
  carried,
  mints,
}: CardIdForOptions): string | null {
  if (mints && kind === 'author' && !branch) {
    throw new Error(
      'an author with no card needs --branch (the branch its work is on, which names its card) or --card ID',
    );
  }
  if (registry.cards && input.role === 'fixer' && !carried) {
    throw new Error('a fixer works on a card: pass --card ID');
  }
  const cardId = mints ? optional(input.mintedCard, 'the minted card', BACKLOG_ID_RE) : carried;
  if (mints && !cardId) {
    throw new Error('a run with no card needs its card stored first (startRun does it)');
  }
  if (registry.cards && kind === 'critic' && !cardId) {
    throw new Error(
      'a critic reviews a card: pass --card ID (once-upon backlog list shows the ids). Without it the board cannot tie the review to its work',
    );
  }
  // a storyteller with no card is let through when it has a branch to read (--pr N or --branch NAME): its story is the work card
  if (registry.cards && kind === 'storyteller' && !cardId && !branch) {
    throw new Error(
      'a storyteller tells a card’s story: pass --card ID (once-upon backlog list shows the ids), --pr N or --branch NAME. Without one the board cannot tie the story to its work',
    );
  }
  return cardId;
}

/** Joins an existing card: it must be open, an author needs no second author, and its repo and branch are the run's. */
export function joinCard(
  registry: RegistryCore,
  input: StartInput,
  who: ReturnType<typeof startWho>,
  cardId: string,
  given: StartGiven,
): { repo: string | null; branch: string | null; pr: number | null } {
  const { name, sid, kind } = who;
  const card = cardFacts(registry, cardId);
  if (!card) {
    throw new Error(`no backlog card ${cardId}`);
  }
  if (card.closed) {
    throw new Error(
      `${cardId} is ${card.closed}: a run cannot start on it${input.resume ? `; ${name}'s thread ended with it (--resume does not make another card: pass --card ID, or start ${name} again with a task)` : ''}`,
    );
  }
  if (kind === 'author') {
    refuseSecondAuthor(registry, cardId, sid, name, input.at);
  }
  // the card's repo and branch are the run's: a typed one is refused, not guessed over. A card carried over from the
  // earlier run takes no typed branch, PR or lane either; its repo is filled from the checkout, so it is not "typed"
  const flags = flagsBesideCard(card, {
    repo: input.card ? given.repo : null,
    branch: given.branch,
    pr: given.pr,
    lane: given.typedLane,
  });
  if (flags.length) {
    throw flagsBesideCardError(flags);
  }
  const branch = card.branch ?? given.branch;
  // a critic or a storyteller has to have work to read: a card with no branch has none
  if ((kind === 'critic' || kind === 'storyteller' || input.role === 'storyteller') && !branch) {
    throw new Error(
      `no branch on ${cardId}: backlog branch ${cardId} <branch>, or agent start ${name} --card ${cardId} --pr N`,
    );
  }
  return { repo: card.repo ?? given.repo, branch, pr: null };
}

/** Refuses an author start when another author of the card is open (a restart of the same sid:name is a fix round, not a second). */
export function refuseSecondAuthor(
  registry: RegistryCore,
  cardId: string,
  sid: string,
  name: string,
  when?: Date,
): void {
  const key = agentId(sid, name);
  const nowMs = (when ?? new Date()).getTime();
  const other = registry.agents().find(
    (one) =>
      one.card === cardId &&
      one.kind === 'author' &&
      agentId(one.sid, one.name) !== key &&
      // an author parked at a question or a story review is not working, so it does not block a fixer
      runIsWorkingLive(one, nowMs),
  );
  if (other) {
    throw new Error(
      `${cardId} already has an open author run (${agentId(other.sid, other.name)}): finish it first (once-upon handback ${other.name}), then start the fixer or the next author under a fresh name`,
    );
  }
}

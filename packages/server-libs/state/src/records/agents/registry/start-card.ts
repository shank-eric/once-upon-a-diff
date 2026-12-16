/** The card a start names, carries over or makes, and the checks a run that joins one gets. */
import { BACKLOG_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { agentId } from '@once-upon-a-diff/terms/ids';
import type { AgentKind } from '../agent-types.ts';
import { runIsWorkingLive } from '../events.ts';
import { optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import type { StartInput, RunCardFacts, RegistryCore } from './types.ts';

/** What a start types beside its name and kind, checked and cleaned. */
export interface StartGiven {
  pr: number | null;
  repo: string | null;
  branch: string | null;
  typedLane: string | null;
  replaces: string | null;
  cwd: string | null;
}

/** Who is starting: the name, the session, the kind, the earlier run of the same sid:name, the task and the slots. */
export interface StartWho {
  name: string;
  sid: string;
  earlier: LedgerAgent | undefined;
  kind: AgentKind;
  task: string;
  slots: number | null;
}

/** What the card checks of a start read: the registry, the input, who is starting and what it typed. */
export interface StartContext {
  registry: RegistryCore;
  input: StartInput;
  who: StartWho;
  given: StartGiven;
}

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
 * The card the run starts on, and the repo, branch and PR it takes from it. A card the run joins has the last word on repo
 * and branch; a run that mints its own card is checked for the shape that needs one.
 */
export function startCard(context: StartContext) {
  const { registry, input, who, given } = context;
  const { name, sid, earlier, kind } = who;
  const { cardId: carried, standing, mints: wouldMint } = cardFor(registry, input, earlier, kind);
  const mints = !!registry.cards && wouldMint;
  const cardId = cardIdFor({ registry, input, kind, branch: given.branch, carried, mints });
  // a card the caller stored for this start has no runs, unless a start that joined it got in first: two authors on one card
  // are the same refusal there
  if (mints && cardId && kind === 'author') {
    refuseSecondAuthor(registry, cardId, { sid, name }, input.at);
  }
  const { repo, branch, pr } =
    registry.cards && cardId && !mints
      ? joinCard(context, cardId)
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
export function cardIdFor(options: CardIdForOptions): string | null {
  const { registry, input, kind, branch, carried, mints } = options;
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
  refuseNoCardToRead(options, cardId);
  return cardId;
}

/** A critic reviews a card, and a storyteller tells one's story or reads a branch (--pr N or --branch NAME): with neither, the board cannot tie the work to its run. */
function refuseNoCardToRead(options: CardIdForOptions, cardId: string | null): void {
  const { registry, kind, branch } = options;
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
}

/** Joins an existing card: it must be open, an author needs no second author, and its repo and branch are the run's. */
export function joinCard(
  context: StartContext,
  cardId: string,
): { repo: string | null; branch: string | null; pr: number | null } {
  const { registry, input, who, given } = context;
  const { name, sid, kind } = who;
  const card = cardFacts(registry, cardId);
  if (!card) {
    throw new Error(`no backlog card ${cardId}`);
  }
  refuseClosedCard(card, cardId, input, name);
  if (kind === 'author') {
    refuseSecondAuthor(registry, cardId, { sid, name }, input.at);
  }
  refuseTypedFlags(card, input, given);
  const branch = card.branch ?? given.branch;
  // a critic or a storyteller has to have work to read: a card with no branch has none
  if ((kind === 'critic' || kind === 'storyteller' || input.role === 'storyteller') && !branch) {
    throw new Error(
      `no branch on ${cardId}: backlog branch ${cardId} <branch>, or agent start ${name} --card ${cardId} --pr N`,
    );
  }
  return { repo: card.repo ?? given.repo, branch, pr: null };
}

function refuseClosedCard(
  card: RunCardFacts,
  cardId: string,
  input: StartInput,
  name: string,
): void {
  if (card.closed) {
    throw new Error(
      `${cardId} is ${card.closed}: a run cannot start on it${input.resume ? `; ${name}'s thread ended with it (--resume does not make another card: pass --card ID, or start ${name} again with a task)` : ''}`,
    );
  }
}

/** The card's repo and branch are the run's: a typed one is refused, not guessed over. */
function refuseTypedFlags(card: RunCardFacts, input: StartInput, given: StartGiven): void {
  // a card carried over from the earlier run takes no typed branch, PR or lane either; its repo is filled from the checkout, so it is not "typed"
  const flags = flagsBesideCard(card, {
    repo: input.card ? given.repo : null,
    branch: given.branch,
    pr: given.pr,
    lane: given.typedLane,
  });
  if (flags.length) {
    throw flagsBesideCardError(flags);
  }
}

/** Refuses an author start when another author of the card is open (a restart of the same sid:name is a fix round, not a second). */
export function refuseSecondAuthor(
  registry: RegistryCore,
  cardId: string,
  who: { sid: string; name: string },
  when?: Date,
): void {
  const key = agentId(who.sid, who.name);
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

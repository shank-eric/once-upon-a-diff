import { canonicalCasing, repoOfCheckout } from '@once-upon-a-diff/foundation/repos';
import { worktreeFacts } from '@once-upon-a-diff/adapters/git';
import { SELF_PREFIX, isSelfName } from '@once-upon-a-diff/terms/ids';
import { newRunId } from '@once-upon-a-diff/foundation/new-ids';
import { canonicalKind } from '@once-upon-a-diff/state/records/agents/events';
import {
  flagsBesideCard,
  flagsBesideCardError,
} from '@once-upon-a-diff/state/records/agents/registry/index';
import { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/index';
import { roleKind, selfProblem } from './roles.ts';
import { joinsByBranch, onlyCardOn, text, validRepo } from './start-context.ts';
import type { Item, Start } from './start-context.ts';
import type { RunStartInput } from './start-types.ts';

/** A name that is a session's own run, or an editor, is refused: those register another way. */
function refuseOtherRegistration(input: RunStartInput): void {
  if (input.resume && input.self) {
    throw new Error(
      '--resume is for a named agent coming back to its own run: a self run is never resumed (each is named for the moment it starts), so start a new one with --self',
    );
  }
  if (input.self) {
    const problem = selfProblem(input);
    if (problem) {
      throw new Error(problem);
    }
  } else if (isSelfName(input.name)) {
    throw new Error(
      `the name ${input.name} is a session’s own run: register it with agent start --self`,
    );
  }
  // an editor is not an agent: it registers through `editor start`, where its slots are required
  if (canonicalKind(text(input.kind)) === 'editor' || input.slots !== undefined) {
    throw new Error('register an editor with: once-upon editor start --slots N');
  }
}

/**
 * A run on a card takes its repo and branch from the card, and what it does from --role: the typed ones are refused
 * (ADR-25, the flip), all named at once, before anything is written. An unknown card is the registry's to refuse.
 */
function refuseFlagsBesideCard(run: Start): void {
  const { input, card } = run;
  if (!card) {
    return;
  }
  const flags = [
    ...(input.kind == null ? [] : ['--kind']),
    ...flagsBesideCard(run.lookup(card) ?? { repo: null, branch: null }, {
      repo: text(input.repo),
      branch: run.typedBranch,
      pr: run.typedPr,
      lane: text(input.lane),
    }),
  ];
  if (flags.length) {
    throw flagsBesideCardError(flags);
  }
}

function refuseNewCardOnJoin(run: Start): void {
  // a critic or fixer never makes a card, so --new-card has nothing to do for it: say so, not drop it
  if (run.input.newCard) {
    throw new Error(
      `a ${run.role ?? 'critic'} works on an existing card, so --new-card is not taken: pass --card ID`,
    );
  }
}

function openCardOfBranch(run: Start): Item | undefined {
  const { input } = run;
  const branch = run.typedBranch ?? worktreeFacts(input.cwd)?.branch ?? null;
  const repo = text(input.repo) ?? repoOfCheckout(input.cwd);
  return branch && !run.typedPr ? onlyCardOn(run, validRepo(repo), branch) : undefined;
}

/**
 * A critic or fixer works on a card: one with no --card but a --branch (or a checkout of a feature branch) is on the open card
 * that branch has, and the card gives the branch and repo from here on. Several open cards are the run's to choose between,
 * and none leaves the missing card for refuseNoWork to say.
 */
function joinCardOfBranch(run: Start): void {
  const { input } = run;
  if (run.card || !joinsByBranch(run)) {
    return;
  }
  refuseNewCardOnJoin(run);
  const found = openCardOfBranch(run);
  if (!found) {
    return;
  }
  run.card = found.id;
  run.typedBranch = null;
  run.joinedCard = { card: found.id, title: found.title, branch: found.branch ?? '' };
  // the lane is the repo's from here on: dropped with a warning, as on any joined run, not refused beside the card
  if (text(input.lane)) {
    run.warn('once-upon: --lane is ignored: a run’s lane is its repo’s');
  }
  run.input = { ...input, repo: null, lane: null };
}

/** An author or fixer (a work run) on a card marked research would leave it unreviewed: its first commit never reaches Agent checks. */
function refuseCodeOnResearchCard({ card, kind, store }: Start): void {
  if (kind !== 'author' || !card) {
    return;
  }
  const marked = store.items().find((one) => one.id === card)?.research;
  if (marked) {
    throw new Error(
      `${card} is a research card (no code): once-upon backlog research ${card} --off before an author or fixer works on it`,
    );
  }
}

// (a storyteller reads a PR or a branch, so either starts it; only its PR is joined to the board's work with no card)
const namesWork = ({ card, typedPr, typedBranch }: Start): boolean =>
  !!(card || typedPr || typedBranch);

/** The roles that need work to read, and the run a story agent's name gives away. */
function refuseNoWork(run: Start): void {
  const { role, card, name } = run;
  if (role === 'storyteller' && !namesWork(run)) {
    throw new Error('a storyteller needs --pr N, --branch NAME or --card ID');
  }
  if (joinsByBranch(run) && !card) {
    throw new Error(`a ${role ?? 'critic'} works on a card: pass --card ID`);
  }
  refuseCodeOnResearchCard(run);
  // a story run with no role, PR, branch or card is a card of its own that no PR story can match (the board shows two
  // cards for one PR): the skill names story agents story-<id>, so the shape is caught here, by name
  if (!role && !namesWork(run) && /^story-/.test(name)) {
    throw new Error('a story run needs --role storyteller with --pr N (or --branch NAME)');
  }
}

/** The repo typed on a start, in the casing the checkout's origin or the other cards use (null when none was typed). */
function typedRepoCasing(input: RunStartInput, store: BacklogStore): string | null {
  return canonicalCasing(text(input.repo), {
    origin: repoOfCheckout(input.cwd),
    cardRepos: store.listed().map((item) => item.repo),
  });
}

/** Reads the input into a Start, refusing the shapes that no card or registry could make sense of. */
export function beginStart(home: string, input: RunStartInput, warn: Start['warn']): Start {
  refuseOtherRegistration(input);
  const store = new BacklogStore(home);
  const role = text(input.role);
  const start: Start = {
    home,
    // a typed repo is kept in the spelling the checkout's origin or the other cards use
    input: { ...input, repo: typedRepoCasing(input, store) },
    warn,
    store,
    lookup: cardLookup(store),
    name: input.self ? `${SELF_PREFIX}${newRunId().slice(2, 8)}` : input.name,
    card: text(input.card),
    role,
    kind: roleKind(role, text(input.kind)),
    typedPr: text(input.pr),
    typedBranch: text(input.branch),
    sid: text(input.sid) ?? input.session?.slice(0, 8) ?? '',
  };
  refuseFlagsBesideCard(start);
  joinCardOfBranch(start);
  refuseNoWork(start);
  return start;
}

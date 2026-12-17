import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { roundBaseOf, type RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { mainCheckout } from './checkout.ts';
import { relatedRuns, type RelatedRun } from './related-runs.ts';
import { joinsByBranch, text, worktreeOn } from './start-context.ts';
import type { Item, Stamp, Start, StartInput, Started } from './start-context.ts';
import type { CardPlan } from './start-card-plan.ts';
import type { StartedRun } from './start-types.ts';

/** Whether the run works in a checkout of its own: an author or a fixer, or a run of the author kind with no role. */
const worksInWorktree = (role: string | null, kind: string | null): boolean =>
  ['author', 'fixer'].includes(role ?? '') || (kind === 'author' && !role);

type Placed = { branch: string | null; repo: string | null };

const worktreeToLink = (
  run: Start,
  onCard: Item,
  stamp: Stamp | null,
  placed: Placed,
): string | null =>
  worksInWorktree(run.role, run.kind)
    ? worktreeOn(run.input.cwd, onCard.branch ?? stamp?.branch ?? placed.branch)
    : null;

function factsToTeach(
  run: Start,
  onCard: Item,
  stamp: Stamp | null,
  placed: Placed,
): Parameters<BacklogStore['link']>[1] {
  return {
    branch: stamp?.branch ?? (onCard.branch ? null : placed.branch),
    repo: onCard.repo ? null : (stamp?.repo ?? placed.repo),
    worktree: worktreeToLink(run, onCard, stamp, placed),
    by: text(run.input.by),
  };
}

/**
 * What the run teaches its card: the checkout an author or fixer works in, and a branch or repo the card lacked (a card an
 * agent made is not started by it: only a backlog card is, `store.start`). Returns the card the run is on.
 */
function teachCard(
  run: Start,
  started: Started,
  stamp: Stamp | null,
  placed: Placed,
): Item | undefined {
  const onCard = started.card
    ? run.store.items().find((one) => one.id === started.card)
    : undefined;
  if (!onCard || isClosed(onCard) || onCard.source === 'backlog') {
    return onCard;
  }
  run.store.link(onCard.id, factsToTeach(run, onCard, stamp, placed));
  return onCard;
}

/** The run is on a backlog card, or a card an agent made that the run did not find: the stamp starts a backlog card on the branch. */
function stampBacklogCard(
  run: Start,
  stamp: Stamp,
  started: { id: string },
  onCard: Item | undefined,
): void {
  const { card } = run;
  if (!card || (onCard && onCard.source !== 'backlog')) {
    return;
  }
  try {
    run.store.start(card, { ...stamp, by: text(run.input.by) });
  } catch (err) {
    throw new Error(
      `run ${started.id} started, but ${card} could not be stamped with ${stamp.branch} (${(err as Error).message}): once-upon backlog branch ${card} ${stamp.branch} repairs it`,
    );
  }
}

/** Whether a run of this kind works on a card's branch: an author (a fixer is one), or a storyteller. */
const writesWork = (kind: string | null): boolean => kind === 'author' || kind === 'storyteller';

/** The repo and branch a run's card attaches to, or null when this run records none. */
function attachTarget(
  run: Start,
  card: BacklogItem,
  placed: Placed,
): { branch: string; repo: string } | null {
  if (isClosed(card) || card.research || !writesWork(run.kind)) {
    return null;
  }
  const branch = card.branch ?? placed.branch;
  const repo = card.repo ?? placed.repo;
  return branch && repo ? { branch, repo } : null;
}

/**
 * A run on a card records the card's link to its work (`attach`, ADR-25): the repo and branch the card has, else the ones the run
 * works on. Only an author, fixer or storyteller run writes it (`writesWork`: a helper, critic, research or plan run on a card is no
 * work on its branch). A card with no branch or repo, a research card and a closed card record none. The run is already registered, so a
 * failure names the repair verb (the same one as the stamp's).
 */
function attachRunCard(
  run: Start,
  started: { id: string; card?: string | null },
  placed: Placed,
): void {
  const card = started.card ? run.store.items().find((one) => one.id === started.card) : undefined;
  const target = card && attachTarget(run, card, placed);
  if (!card || !target) {
    return;
  }
  const { branch, repo } = target;
  try {
    run.store.attach(card.id, { repo, branch, by: text(run.input.by) });
  } catch (err) {
    throw new Error(
      `run ${started.id} started, but ${card.id} could not be attached to ${branch} (${(err as Error).message}): once-upon backlog branch ${card.id} ${branch} repairs it`,
    );
  }
}

/** The session's earlier no-card runs, for a start that made its own card (not --card, a join, --new-card or --self). */
export function relatedOf(
  run: Start,
  agents: LedgerAgent[],
  startInput: StartInput,
  plan: CardPlan,
): RelatedRun[] {
  const isOwnCardStart = !!plan.minted && !run.joinedCard && !run.input.self && !run.input.newCard;
  if (!isOwnCardStart || !run.sid) {
    return [];
  }
  return relatedRuns({
    agents,
    items: run.store.items(),
    name: run.name,
    sid: run.sid,
    repo: startInput.repo ?? null,
    branch: startInput.branch ?? null,
    now: run.input.at ?? new Date(),
  });
}

/** The card's later review round the run is in, when the card (its branch, or the run's) has new commits on top of a push. */
function roundOfStart(
  run: Start,
  onCard: Item | undefined,
  branch: string | null,
): RoundBase | null {
  const onBranch = onCard?.branch ?? branch;
  if (!onCard || !onBranch) {
    return null;
  }
  const runs = runsOf(onCard, readAgents(run.home).agents);
  return roundBaseOf({ branch: onBranch, pr: onCard.pr }, runs, mainCheckout(run.input.cwd));
}

export interface Accepted {
  started: Started;
  startInput: StartInput;
  plan: CardPlan;
  stamp: Stamp | null;
  branch: string | null;
  related: RelatedRun[];
}

function writeCardFacts(run: Start, accepted: Accepted): Item | undefined {
  const { started, startInput, plan, stamp, branch } = accepted;
  // the join's writes, now that the start is accepted: what the card lacked
  if (plan.join?.link) {
    run.store.link(plan.join.joined.card, {
      ...plan.join.link,
      by: run.name.slice(0, RUN_NAME_MAX),
    });
  }
  const onCard = teachCard(run, started, stamp, { branch, repo: startInput.repo ?? null });
  if (stamp) {
    stampBacklogCard(run, stamp, started, onCard);
  }
  attachRunCard(run, started, {
    branch: stamp?.branch ?? branch,
    repo: stamp?.repo ?? startInput.repo ?? null,
  });
  return onCard;
}

export function settleStart(run: Start, accepted: Accepted): StartedRun {
  const { started, plan, stamp, branch, related } = accepted;
  const onCard = writeCardFacts(run, accepted);
  return {
    ...started,
    stamped: run.card && stamp ? stamp : null,
    joined: plan.join?.joined ?? run.joinedCard ?? null,
    related,
    newCardAllowed: !joinsByBranch(run),
    round: roundOfStart(run, onCard, branch),
  };
}

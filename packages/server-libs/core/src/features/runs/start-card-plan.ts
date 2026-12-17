import { RUN_NAME_MAX, SESSION_RE } from '@once-upon-a-diff/terms/patterns';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { BACKLOG_NOTE_MAX } from '@once-upon-a-diff/terms/text';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { repoOfCheckout } from '@once-upon-a-diff/foundation/repos';
import type { AgentKind } from '@once-upon-a-diff/state/records/agents/agent-types';
import { ensureCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { implicitTitle } from '@once-upon-a-diff/state/records/agents/implicit';
import type { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { LinkInput } from '@once-upon-a-diff/state/queues/backlog/index';
import { onlyCardOn, text, validRepo, worktreeOn } from './start-context.ts';
import type { Start, StartInput, Started } from './start-context.ts';
import type { StartedRun } from './start-types.ts';

/** The card a start joined, and what to write to it once the start is accepted. */
interface Join {
  joined: NonNullable<StartedRun['joined']>;
  /** what the card lacked, which the join teaches it; null when the card was just made */
  link: Pick<LinkInput, 'repo' | 'branch' | 'worktree' | 'session'> | null;
}

/**
 * The open stored card on the branch: finding it writes nothing, so a start the registry then refuses leaves the card as it was.
 */
function openCardOn(run: Start, repo: string | null, branch: string): Join | null {
  const open = onlyCardOn(run, repo, branch);
  if (!open) {
    return null;
  }
  const sessionOk = !!run.input.session && SESSION_RE.test(run.input.session);
  return {
    joined: { card: open.id, title: open.title, branch: open.branch ?? '' },
    link: {
      repo: open.repo ? null : repo,
      branch: open.branch ? null : branch,
      worktree: open.worktree ? null : worktreeOn(run.input.cwd, branch),
      session: open.session || !sessionOk ? null : run.input.session,
    },
  };
}

/**
 * Makes the card this run is the start of. The find above and the make are one step in ensureCard, so two starts on one branch
 * make one card: a start that joined this card between the find and the make is joined and linked.
 */
function makeCard(
  run: Start,
  {
    id,
    repo,
    branch,
    joinable,
  }: { id: string; repo: string | null; branch: string | null; joinable: string | null },
): Join | null {
  const task = run.input.task.trim();
  const title = implicitTitle(task) || run.name;
  const sessionOk = !!run.input.session && SESSION_RE.test(run.input.session);
  const made = ensureCard(run.store, {
    id,
    source: 'agent',
    title,
    note: task && task !== title ? task.slice(0, BACKLOG_NOTE_MAX) : null,
    repo,
    branch,
    worktree: worktreeOn(run.input.cwd, branch),
    session: sessionOk ? run.input.session : null,
    by: run.name.slice(0, RUN_NAME_MAX),
    joinBranch: !!joinable,
  });
  return made.joined
    ? {
        joined: { card: made.item.id, title: made.item.title, branch: made.item.branch ?? '' },
        link: null,
      }
    : null;
}

/** A run on the card it joined: the card gives the repo and branch, which the registry refuses beside a card. */
function runOnJoinedCard(run: Start, startInput: StartInput, card: string): void {
  startInput.card = card;
  startInput.repo = null;
  startInput.branch = null;
  startInput.pr = null;
  // a lane is dropped with a warning, as on a run that makes its card (the registry refuses one beside a card)
  if (startInput.lane) {
    run.warn('once-upon: --lane is ignored: a run’s lane is its repo’s');
    startInput.lane = null;
  }
}

/** The card the start made or joined: `minted` when the registry is to make it, `join` when it joined an open one. */
export interface CardPlan {
  minted: string | null;
  join: Join | null;
}

const joinableBranch = (run: Start, branch: string | null): string | null =>
  !run.input.newCard && isFeatureBranch(branch) ? branch : null;

/**
 * A run with no card makes its own (the registry mints its id): the card is stored first, with that id, so the run row and
 * the card agree. An author with no branch is refused by the registry, so nothing is stored for it. A run on a branch whose
 * card is still open (a story, a finished author run, a card not landed or dropped) joins that card instead, unless
 * --new-card.
 */
export function planCard(
  run: Start,
  registry: AgentRegistry,
  startInput: StartInput,
  branch: string | null,
): CardPlan {
  if (!registry.wouldMint(startInput) || (run.kind === 'author' && !branch)) {
    return { minted: null, join: null };
  }
  const minted = newId('bl');
  const cardRepo = validRepo(startInput.repo);
  const joinable = joinableBranch(run, branch);
  const found =
    (joinable ? openCardOn(run, cardRepo, joinable) : null) ??
    makeCard(run, { id: minted, repo: cardRepo, branch, joinable });
  if (!found) {
    return { minted, join: null };
  }
  runOnJoinedCard(run, startInput, found.joined.card);
  return { minted: null, join: found };
}

/** What the registry is asked to start. */
export function startInputOf(
  run: Start,
  placed: { branch: string | null; pr: string | null; claudePid: number | null },
): StartInput {
  const { input, card } = run;
  return {
    name: run.name,
    sid: run.sid,
    session: input.session,
    claudePid: placed.claudePid,
    kind: (run.kind ?? undefined) as AgentKind | undefined,
    standing: input.standing,
    ...(input.deployFix ? { deployFix: true } : {}),
    ...(input.conflictFix ? { conflictFix: true } : {}),
    ...(input.rebase ? { rebase: true } : {}),
    task: input.task,
    model: text(input.model),
    effort: text(input.effort),
    // the checkout the agent works in names the repo unless --repo says otherwise; a run on a card takes the card's
    repo: text(input.repo) ?? (card ? null : repoOfCheckout(input.cwd)),
    branch: placed.branch,
    pr: placed.pr,
    cwd: input.cwd,
    card,
    newCard: !!input.newCard,
    ...(input.resume ? { resume: true } : {}),
    replaces: text(input.replaces),
    role: run.role as NonNullable<StartInput['role']> | null,
    lane: text(input.lane),
    notes: text(input.notes),
    by: text(input.by),
    ...(input.at ? { at: input.at } : {}),
  };
}

/** Asks the registry to start the run; a start that joined a card with an open author says how to make another. */
export function registryStart(
  run: Start,
  registry: AgentRegistry,
  asked: { startInput: StartInput; plan: CardPlan; branch: string | null },
): Started {
  const { startInput, plan, branch } = asked;
  try {
    return registry.start({ ...startInput, mintedCard: plan.minted }, run.warn);
  } catch (err) {
    if (plan.join && /already has an open author run/.test((err as Error).message)) {
      throw new Error(
        `${(err as Error).message} (${branch} already has the open card ${plan.join.joined.card}; --new-card starts another)`,
      );
    }
    throw err;
  }
}

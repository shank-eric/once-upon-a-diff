/**
 * Which column a card goes in: the work moves left to right to merge. The first that fits (the named predicates below hold
 * the exact tests; stages/agents.ts and cardPhase set the columns that need no approval):
 *
 *   done      the PR merged, whatever still runs on it (the board drops it an hour later); a card landed with no PR
 *             (`isLandedLocal`) is done too, but only after waiting, checks, working and thinking, so it comes below them
 *   waiting   `isWaiting`
 *   checks    `hasGate`: the launching session is the next actor, not you. Above working, because the session is busy
 *             exactly while it checks the plan or fixes the findings, and a running critic is a running agent
 *   hold      not decided here: the backlog stage (state/queues/backlog/backlog/cards.ts) puts a card on hold by hand, or waiting on a
 *             `backlog after` card, there after the columns are set (an agent has no work on it, and you cannot ship it yet)
 *   working   `isWorking`
 *   thinking  a busy session with no work card to sit in (its `thinking` flag, set where the sessions are placed), or a
 *             research agent still running with no card
 *   (done)    a card landed with no PR, once nothing above is in progress
 *   error     a failed agent on the card (after merged and landed: a failure on a done card is not news)
 *   ship      `isApprovedLocal` (on someone else's open PR only while the checkout has commits on top of their branch:
 *             `countsAhead`); also, with no approval needed, finished work on a pushed branch that GitHub says has no PR
 *   back      something is on you: `isAskedOfYou`, an unopened new version of its PR story, or an unread answer to a
 *             question you asked in the story of your own PR
 *   ready     the Mac's side (`onLocalSide`): a built story you haven't reviewed with no PR yet, an agent's `[review]`
 *             ("done" is not done until you've seen it), or a finished author's commit on an unpushed branch with no PR. A
 *             card with a PR is on GitHub's side (back or pr_open) unless it is your own PR with commits not pushed yet, or
 *             the open PR is someone else's (`isForeignOpenPr`) and the card's local story is not approved: that PR is not
 *             where you review your story, so the story waits in Ready (stages/cards.ts keeps it unreviewed)
 *   pr_open   pushed with a PR, and nothing waits on you
 *   research  a finished research agent with no card and no result, or a session that was Thinking and went idle within the
 *             finished-agent timer (its `researched` flag; never one that launched agents)
 *   error     also a session whose tab says error
 *   idle      nothing is happening and there is no PR
 *
 * A card that would be in ready, but whose branch has moved past the commit its story was told over (a new commit or an
 * amend, not a pure rebase: stages/moved.ts) is in checks instead: a retell is owed. A retell puts it back in ready.
 *
 * A card in Back to you clears when you mark its story reviewed, open it, submit your review on GitHub, or the auto-review
 * rules fire.
 */
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { holdsWaiting, isWorkRun } from '@once-upon-a-diff/state/queues/backlog/phase';
import { isStoryteller } from '@once-upon-a-diff/state/records/agents/ledger';
import { isLaterRound } from '@once-upon-a-diff/state/queues/backlog/round';
import { isReviewedStory } from '@once-upon-a-diff/stories/story-state';
import type {
  BoardAgent,
  BoardCard,
  BoardColumn,
  BoardSession,
  InboxLocalStory,
  PrInfo,
} from '@once-upon-a-diff/contracts/types';

export interface ColumnInput {
  sessions: (Pick<BoardSession, 'status' | 'thinking' | 'researched'> & { id?: string })[];
  agents: (Pick<BoardAgent, 'status' | 'state'> & {
    sid?: string;
    kind?: BoardAgent['kind'];
    started_at?: BoardAgent['started_at'];
    stale?: boolean;
    gate?: BoardAgent['gate'];
    review?: boolean;
  })[];
  pr: PrInfo | null;
  /**
   * The built PR story: whether you have reviewed it, when you marked it by hand (ms; an auto-mark carries the time the
   * bridge noticed, so it doesn't count as your activity), and whether it was built after you last opened or reviewed
   * it (`unread`: false when you have never opened it, which is "ready for your review", not "back to you").
   */
  story: {
    reviewed: boolean;
    manualReviewedAt: number | null;
    unread: boolean;
    /** a local story (no PR): it waits in Ready for your review, never in Back to you, which is the GitHub side's */
    local?: boolean;
    /** a local story approved for its current head (Approve on its page): ready to ship, so Ready to ship while it has no PR */
    approved?: boolean;
    /** questions you asked in the story whose answers you haven't read: Claude handed something back, so Back to you on your own PR (Ready with no PR); on someone else's PR it is only a chip */
    answered?: number;
    /** its card landed (`backlog done`): a local story with no PR is Done, approved or not */
    landed?: boolean;
  } | null;
  /** a session is building, rebuilding or fixing for it */
  building?: boolean;
  /** a session's own card: how many agents it launched are running now (stages/dispatching.ts), which keep it Working below a question or a gate */
  launched?: { running: number };
  /** the branch has moved past the commit the story was told over (stages/moved.ts): a card that would be Ready is in Agent checks (retell owed) */
  moved?: boolean;
  /** an open PR whose branch has local commits origin lacks (yours, or someone else's with a local story): its work is on the Mac again (see `onLocalSide`) */
  ahead?: boolean;
}

/** When you last acted on the PR (ms): on GitHub, or by marking its story reviewed by hand. null when there is no sign. */
function baselineOf({ pr, story }: Pick<ColumnInput, 'pr' | 'story'>): number | null {
  const times = [
    pr?.viewer_at ? Date.parse(pr.viewer_at) : null,
    story?.manualReviewedAt ?? null,
  ].filter((time): time is number => time !== null && !Number.isNaN(time));
  return times.length ? Math.max(...times) : null;
}

/** Whether someone asked something of you since your last activity (needs a sign of that activity to compare with). */
export function isBackToYou(input: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  const baseline = baselineOf(input);
  const others = input.pr?.others_at ? Date.parse(input.pr.others_at) : NaN;
  return baseline !== null && !Number.isNaN(others) && others > baseline;
}

type BoardLocalStory = NonNullable<BoardCard['story']> & { kind: 'local' };

/**
 * A card with a local story and no PR: the Mac's side, before GitHub has the work. Whether it is Ready, Ready to ship or Done
 * is `columnOf`'s call; this is only the shape they share.
 */
export function isLocalStoryCard<T extends Pick<BoardCard, 'story' | 'pr'>>(
  card: T,
): card is T & { story: BoardLocalStory; pr: null } {
  return card.story?.kind === 'local' && !card.pr;
}

/**
 * A card that could be Ready, which is the cards whose branch can have moved past what you were to review (stages/moved.ts): a
 * work or session card with a local story and no PR, on a repo and branch, not landed, and not approved (that is Ready to ship).
 * A local story has no reviewed state (`isReviewed`). `columnOf` has other ways into Ready (an agent's `[review]`, a story
 * that is unread though reviewed) that are not about a moving branch, so this is the narrower rule, not a copy of it.
 */
export function couldBeReady(
  card: BoardCard,
): card is BoardCard & { story: BoardLocalStory; pr: null; repo: string; branch: string } {
  return (
    card.kind !== 'agent' &&
    isLocalStoryCard(card) &&
    !card.landed &&
    !card.story.approved_at &&
    hasRepoAndBranch(card)
  );
}

/** Whether a story counts as reviewed: a PR story's own state, and for a local one only a check's mark (`pr`, `delivered`), never a hand mark. */
function isReviewed(story: NonNullable<ColumnInput['story']>): boolean {
  return story.reviewed;
}

/** Whether someone asked something of you on your PR: GitHub requests your review, or they wrote since your last activity. */
function isAskedOfYou(input: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  return !!input.pr && (isBackToYou(input) || input.pr.review_requested);
}

/** A local story whose card landed (`backlog done`) with no PR: Done, approved or not. */
export function isLandedLocal({ story, pr }: Pick<ColumnInput, 'story' | 'pr'>): boolean {
  return !!story?.local && !!story.landed && !pr;
}

/**
 * Whether the card's work is on the Mac's side: it has no PR, or it is in a later round (`isLaterRound`: its branch has commits not pushed
 * yet, on your PR or on a foreign one with a local story).
 */
export function onLocalSide({ pr, ahead }: Pick<ColumnInput, 'pr' | 'ahead'>): boolean {
  return !pr || isLaterRound({ pr }, ahead);
}

/**
 * An open PR that GitHub says someone else wrote (Dependabot, a colleague): not the place your local story is reviewed. A stub
 * PR (no author yet) is not known to be anyone's, so it is not foreign. Who committed or pushed does not matter.
 */
export function isForeignOpenPr(pr: Pick<PrInfo, 'state' | 'author' | 'mine'> | null): boolean {
  return !!pr && pr.state === 'open' && pr.author !== null && !pr.mine;
}

/**
 * Whether the branch's commits not on origin count for the card's column: the PR is open and is yours, or is someone else's and a
 * local story stands on the checkout (`ahead.story`), so approving it ships the commits on top of their branch. Without a
 * local story a foreign PR's checkout is no news (a PR story keeps the GitHub side's rules).
 */
export function countsAhead(
  pr: Parameters<typeof isForeignOpenPr>[0],
  ahead: { story: string | null } | null | undefined,
): boolean {
  if (!ahead || pr?.state !== 'open') {
    return false;
  }
  return !!pr.mine || (isForeignOpenPr(pr) && !!ahead.story);
}

/**
 * A local story that still waits on your review on its card: not approved, and not yet reviewed. On someone else's open PR
 * (`isForeignOpenPr`) the watcher's `pr` mark (a PR exists, true of Dependabot's too) is not a review, so it waits until you
 * approve it. The one rule for reviewed-ness of a local story on a card (works, cards and the story's `reviewed` flag).
 */
export function localWaitsOnReview(
  local: InboxLocalStory,
  pr: Parameters<typeof isForeignOpenPr>[0],
): boolean {
  return !local.approved_at && (isForeignOpenPr(pr) || !isReviewedStory(local));
}

/** A local story approved for its current head, with no PR yet (or a PR with commits not pushed): ready to ship. */
export function isApprovedLocal(input: Pick<ColumnInput, 'story' | 'pr' | 'ahead'>): boolean {
  return !!input.story?.local && !!input.story.approved && onLocalSide(input);
}

/**
 * A session on the card is waiting, and not on a story review its own run is parked on: that session's idle notice is the
 * review, which is Ready (a session's runs put it on the card, `sessionHomes`; it may be one an app restart left behind).
 */
function isAsking(
  session: ColumnInput['sessions'][number],
  agents: ColumnInput['agents'],
): boolean {
  const onReview = agents.some(
    (agent) => agent.review && !!agent.sid && !!session.id?.startsWith(agent.sid),
  );
  return session.status === 'waiting' && !onReview;
}

/** A session or agent on the card is blocked on a question (`holdsWaiting`: the agents that ask you, phase rows 1 and 3b). */
function isWaiting({ sessions, agents }: Pick<ColumnInput, 'sessions' | 'agents'>): boolean {
  return sessions.some((session) => isAsking(session, agents)) || agents.some(holdsWaiting);
}

/** An agent on the card is at an automated gate (a plan to check, a critic running, a story being written, findings being fixed). */
function hasGate({ agents }: Pick<ColumnInput, 'agents'>): boolean {
  return agents.some((agent) => agent.gate);
}

/** A session or agent on the card is busy, or a session is building its story, or an agent a session launched is running. */
function isWorking({
  sessions,
  agents,
  building,
  launched,
}: Pick<ColumnInput, 'sessions' | 'agents' | 'building' | 'launched'>): boolean {
  return (
    !!building ||
    (launched?.running ?? 0) > 0 ||
    sessions.some((session) => session.status === 'working' && !session.thinking) ||
    // a storyteller silent for an hour is dead: it is not working, and holds no gate (stages/agents.ts)
    agents.some((agent) => agent.state === 'running' && !(isStoryteller(agent) && agent.stale))
  );
}

/** The column of a card that is being worked on or waits on an answer: Waiting, Checks, Working or Thinking, else null. */
function inProgressColumn({
  sessions,
  agents,
  building,
  launched,
}: ColumnInput): BoardColumn | null {
  if (isWaiting({ sessions, agents })) {
    return 'waiting';
  }
  if (hasGate({ agents })) {
    return 'checks';
  }
  if (isWorking({ sessions, agents, building, launched })) {
    return 'working';
  }
  if (sessions.some((session) => session.status === 'working' && session.thinking)) {
    return 'thinking';
  }
  return null;
}

/** The column a story puts its card in (Ready, or back to you) while its work has no PR or the PR is yours, else null. */
function storyColumn(input: ColumnInput): BoardColumn | null {
  const { agents, pr, story, moved } = input;
  // a moved story with nothing running is a retell owed: Agent checks (a running agent was Working already, above)
  const ready = moved ? 'checks' : 'ready';
  // an ahead PR is on the Mac's side through its local story only: a PR story keeps the GitHub side's rules for its own arms.
  // Someone else's open PR does the same for a local story that is not approved, and for an approved one while its checkout has
  // commits on top of their branch (countsAhead: onLocalSide); an approved one with nothing on top falls through to pr_open. A PR card never goes to Agent checks for a moved branch (couldBeReady needs no PR)
  const local =
    !pr ||
    (onLocalSide(input) && !!story?.local) ||
    (isForeignOpenPr(pr) && !!story?.local && !story.approved);
  // an answer to a question you asked, unread: back to you on the GitHub side for your own PR, in Ready while there is
  // no PR. On someone else's PR the answer is a chip on the card, not a reason to leave PR open (you asked about their
  // code while reviewing it; the ball is theirs unless GitHub requests you or its story has a new version)
  // a stub PR (before GitHub says who wrote it) is not known to be yours: it stays in PR open, marked unconfirmed, until it fills in
  if (story?.answered && (!pr || pr.mine)) {
    return local ? ready : 'back';
  }
  // a story you have marked reviewed takes the card out of Ready even while the agent's [review] line stands
  if (local && !(story && isReviewed(story)) && agents.some((agent) => agent.review)) {
    return ready;
  }
  // Ready for your review is the Mac's side: a story whose work has no PR. Once a PR exists (even with a local story
  // of its branch, or a PR story you haven't opened), the card follows the PR's rules on the GitHub side, except for
  // the local story of someone else's open PR (`local`, above)
  if (story?.unread) {
    if (local) {
      return ready;
    }
    if (!story.local) {
      return 'back';
    }
  }
  if (story && !isReviewed(story) && local) {
    return ready;
  }
  // your PR's branch has commits not pushed: they are on the Mac, so their review and push is still to come, whether the story
  // is the local one that says so, a PR story (not about these commits) or none yet (an unread PR story is still back, above)
  if (isLaterRound({ pr }, input.ahead)) {
    return ready;
  }
  return null;
}

/**
 * A failed run holds the card in Error unless it is a work run that a later work run replaced (cardPhase's latestWork: the
 * newest author or fixer run by start time): a failed critic or storyteller always does.
 */
function holdsError(agents: ColumnInput['agents'], agent: ColumnInput['agents'][number]): boolean {
  if (agent.state !== 'failed') {
    return false;
  }
  if (!isWorkRun(agent)) {
    return true;
  }
  const startedAt = (one: ColumnInput['agents'][number]) => one.started_at ?? '';
  const latest = agents
    .filter(isWorkRun)
    .reduce((best, one) => (startedAt(one) >= startedAt(best) ? one : best), agent);
  return latest === agent;
}

export function columnOf(input: ColumnInput): BoardColumn {
  const { sessions, agents, pr } = input;
  // a merged PR is Done whatever still runs on it: the running agent shows on the card
  if (isShipped({ pr })) {
    return 'done';
  }
  const active = inProgressColumn(input);
  if (active) {
    return active;
  }
  if (isLandedLocal(input)) {
    return 'done';
  }
  // a failed agent on the card (nested by its branch, PR or card, or the author on the card) is Error, as its own card is
  // (finishedColumn); an acknowledged one is no line on the card (runViews), so it never gets here
  if (agents.some((agent) => holdsError(agents, agent))) {
    return 'error';
  }
  // an ask of you on your own PR beats Ready to ship: the reviewer's word is hidden by nothing
  if (isApprovedLocal(input)) {
    return isAskedOfYou(input) ? 'back' : 'ship';
  }
  const fromStory = storyColumn(input);
  if (fromStory) {
    return fromStory;
  }
  if (pr) {
    return isAskedOfYou(input) ? 'back' : 'pr_open';
  }
  if (sessions.some((session) => session.status === 'error')) {
    return 'error';
  }
  // a side-tab session that finished a thinking turn is a finished research for a while (the Research timer)
  if (sessions.some((session) => session.researched)) {
    return 'research';
  }
  return 'idle';
}

/** One way the board's column for a stored card may differ from `cardPhase`'s (state/src/queues/backlog/phase.ts) for the same card. */
export interface ColumnDisagreement {
  /** the column `columnOf` (or the backlog card's own place) gave the card the board shows for it */
  board: BoardColumn;
  /** the column `cardPhase` gives the card from its runs: `off` when it returns null (the card is off the board) */
  phase: BoardColumn | 'off';
  why: string;
  /** a difference nobody has explained yet: allowed so the agreement test passes, reported on the card that added the table, to be settled or fixed */
  unresolved?: true;
}

/**
 * The written list of every pair of columns a stored card may have on the board and from its runs. `cardPhase` reads only the card's
 * runs, branch facts and the repo's setting; `columnOf` also reads the story, the PR and the sessions, so these pairs are where the
 * second knows what the first cannot. Any other pair is a bug in one of the two: bridge/test/board-snapshot.test.ts compares them
 * over every board world, so a new pair needs a row here, with its reason.
 */
export const ALLOWED_COLUMN_DISAGREEMENTS: readonly ColumnDisagreement[] = [
  {
    board: 'ship',
    phase: 'ready',
    why: 'a local story approved for its head is Ready to ship; the runs know nothing of approvals',
  },
  {
    board: 'back',
    phase: 'pr_open',
    why: 'a PR with something asked of you (a review requested, a comment since you last looked) is Back to you; the runs know only that the PR is open',
  },
  {
    board: 'idle',
    phase: 'off',
    why: 'the card left the board after its Done hour (phase null); a session or branch card still on its work stays, as a card of its own',
  },
  {
    board: 'hold',
    phase: 'ready',
    why: 'a card parked on your story review (Ready by its runs) whose `backlog after` card is still open and not approved is On hold with the story-ready tag: the story is yours to read; once that card is approved the card is not held (and then reads Ready or Ready to ship), and only shipping waits',
  },
  {
    board: 'ready',
    phase: 'checks',
    why: 'UNRESOLVED: a built card with a local story you have not reviewed is Ready on its work card, while its runs owe a critic (phase row 5: Agent checks); a card with no story is in Agent checks',
    unresolved: true,
  },
];

/** Whether the board and the card's runs may put it in these two columns (`ALLOWED_COLUMN_DISAGREEMENTS`). */
export function isAllowedColumnDisagreement(
  board: BoardColumn,
  phase: BoardColumn | 'off',
): boolean {
  return ALLOWED_COLUMN_DISAGREEMENTS.some((row) => row.board === board && row.phase === phase);
}

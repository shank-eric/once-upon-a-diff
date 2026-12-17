/**
 * Which column a card goes in: the work moves left to right to merge. The first that fits (the named predicates below hold
 * the exact tests; stages/agents.ts and cardPhase set the columns that need no approval):
 *
 *   done      the PR merged, whatever still runs on it (the board drops it an hour later); a card landed with no PR
 *             (`isLandedLocal`) is done too, but only after waiting, checks, working and thinking, so it comes below them
 *   waiting   `isWaiting`
 *   checks    `hasGate`: the launching session is the next actor, not you. Above working, because the session is busy
 *             exactly while it checks the plan or fixes the findings, and a running critic is a running agent
 *   hold      not decided here: the backlog stage (state/queues/backlog/cards/index.ts) puts a card on hold by hand, or waiting on a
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
 *             where you review your story, so the story waits in Ready (stages/story-card.ts keeps it unreviewed)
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
import { decidesColumn } from '@once-upon-a-diff/terms/listed-sessions';
import { holdsError } from '@once-upon-a-diff/state/queues/backlog/phase';
import { isLaterRound } from '@once-upon-a-diff/state/queues/backlog/round';
import type { BoardColumn } from '@once-upon-a-diff/contracts/types';
import type { ColumnInput } from './column-input.ts';
import { inProgressColumn } from './column-in-progress.ts';
import {
  isApprovedLocal,
  isAskedOfYou,
  isForeignOpenPr,
  isLandedLocal,
  isReviewed,
  onLocalSide,
} from './column-predicates.ts';

export type { ColumnInput } from './column-input.ts';
export {
  couldBeReady,
  countsAhead,
  isApprovedLocal,
  isBackToYou,
  isForeignOpenPr,
  isLandedLocal,
  isLocalStoryCard,
  localWaitsOnReview,
  onLocalSide,
} from './column-predicates.ts';
export {
  ALLOWED_COLUMN_DISAGREEMENTS,
  isAllowedColumnDisagreement,
  isAllowedFileDisagreement,
  type ColumnDisagreement,
} from './column-disagreements.ts';

/**
 * Whether the card's work is on the Mac's side as its story sees it. An ahead PR is on the Mac's side through its local story only:
 * a PR story keeps the GitHub side's rules for its own arms. Someone else's open PR does the same for a local story that is not
 * approved, and for an approved one while its checkout has commits on top of their branch (countsAhead: onLocalSide); an approved
 * one with nothing on top falls through to pr_open. A PR card never goes to Agent checks for a moved branch (couldBeReady needs no PR)
 */
function isLocalWork(input: ColumnInput): boolean {
  const { pr, story } = input;
  return (
    !pr ||
    (onLocalSide(input) && !!story?.local) ||
    (isForeignOpenPr(pr) && !!story?.local && !story.approved)
  );
}

/**
 * An answer to a question you asked, unread: back to you on the GitHub side for your own PR, in Ready while there is no PR. On
 * someone else's PR the answer is a chip on the card, not a reason to leave PR open (you asked about their code while
 * reviewing it; the ball is theirs unless GitHub requests you or its story has a new version). A stub PR (before GitHub says
 * who wrote it) is not known to be yours: it stays in PR open, marked unconfirmed, until it fills in
 */
function hasAnswerForYou({ pr, story }: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  return !!story?.answered && (!pr || pr.mine);
}

/** A story you have marked reviewed takes the card out of Ready even while the agent's [review] line stands. */
function isParkedForReview(input: ColumnInput, local: boolean): boolean {
  const { story, agents } = input;
  return local && !(story && isReviewed(story)) && agents.some((agent) => agent.review);
}

/**
 * Ready for your review is the Mac's side: a story whose work has no PR. Once a PR exists (even with a local story of its
 * branch, or a PR story you haven't opened), the card follows the PR's rules on the GitHub side, except for the local story of
 * someone else's open PR (`local`)
 */
function unreadColumn(
  story: ColumnInput['story'],
  local: boolean,
  ready: BoardColumn,
): BoardColumn | null {
  if (!story?.unread) {
    return null;
  }
  if (local) {
    return ready;
  }
  return story.local ? null : 'back';
}

/** The column a story puts its card in (Ready, or back to you) while its work has no PR or the PR is yours, else null. */
function storyColumn(input: ColumnInput): BoardColumn | null {
  const { pr, story, moved } = input;
  // a moved story with nothing running is a retell owed: Agent checks (a running agent was Working already, above)
  const ready = moved ? 'checks' : 'ready';
  const local = isLocalWork(input);
  if (hasAnswerForYou(input)) {
    return local ? ready : 'back';
  }
  if (isParkedForReview(input, local)) {
    return ready;
  }
  const unread = unreadColumn(story, local, ready);
  if (unread) {
    return unread;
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

const startedMs = (agent: ColumnInput['agents'][number]): number =>
  Date.parse(agent.started_at ?? '') || 0;

/** The column of a card its story does not place: a PR's, a session's error or research, else idle. */
function withoutStoryColumn(input: ColumnInput): BoardColumn {
  const { sessions, pr } = input;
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

export function columnOf(whole: ColumnInput): BoardColumn {
  const input = { ...whole, sessions: whole.sessions.filter(decidesColumn) };
  const { agents, pr } = input;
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
  if (agents.some((agent) => holdsError(agents, agent, startedMs))) {
    return 'error';
  }
  // an ask of you on your own PR beats Ready to ship: the reviewer's word is hidden by nothing
  if (isApprovedLocal(input)) {
    return isAskedOfYou(input) ? 'back' : 'ship';
  }
  return storyColumn(input) ?? withoutStoryColumn(input);
}

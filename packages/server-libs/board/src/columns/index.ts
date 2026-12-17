/** The first rule that fits, in the order set out in ADR-7. */
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { decidesColumn } from '@once-upon-a-diff/terms/listed-sessions';
import { holdsError } from '@once-upon-a-diff/state/queues/backlog/phase';
import { isLaterRound } from '@once-upon-a-diff/state/queues/backlog/round';
import type { BoardColumn } from '@once-upon-a-diff/contracts/types';
import type { ColumnInput } from './input.ts';
import { inProgressColumn } from './in-progress.ts';
import {
  isApprovedLocal,
  isAskedOfYou,
  isForeignOpenPr,
  isLandedLocal,
  isReviewed,
  onLocalSide,
} from './predicates.ts';

export type { ColumnInput } from './input.ts';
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
} from './predicates.ts';
export {
  ALLOWED_COLUMN_DISAGREEMENTS,
  isAllowedColumnDisagreement,
  isAllowedFileDisagreement,
  type ColumnDisagreement,
} from './disagreements.ts';

/** An ahead PR is on the Mac's side through its local story only; a PR story keeps the GitHub side's rules. */
function isLocalWork(input: ColumnInput): boolean {
  const { pr, story } = input;
  return (
    !pr ||
    (onLocalSide(input) && !!story?.local) ||
    (isForeignOpenPr(pr) && !!story?.local && !story.approved)
  );
}

/** On someone else's PR an answer is a chip, not a reason to leave PR open; a stub PR is not known to be yours. */
function hasAnswerForYou({ pr, story }: Pick<ColumnInput, 'pr' | 'story'>): boolean {
  return !!story?.answered && (!pr || pr.mine);
}

/** A story you have marked reviewed takes the card out of Ready even while the agent's [review] line stands. */
function isParkedForReview(input: ColumnInput, local: boolean): boolean {
  const { story, agents } = input;
  return local && !(story && isReviewed(story)) && agents.some((agent) => agent.review);
}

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

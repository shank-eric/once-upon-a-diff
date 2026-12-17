import { agentWorkKey, isSelfName } from '@once-upon-a-diff/terms/ids';
import { type PendingReview } from '../agent-home.ts';
import { readyColumn } from '@once-upon-a-diff/state/queues/backlog/ready';
import { readyFactsFor } from './ready-facts.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { laneOf } from './lanes.ts';
import type { WorktreeFacts } from '../worktrees/worktrees.ts';
import type {
  BoardAgent,
  BoardCard,
  BoardColumn,
  BoardSession,
} from '@once-upon-a-diff/contracts/types';
import { NO_PARENT, isFinished } from './agents.ts';
import type { BuildContext, PinnedVoice } from './types.ts';

const AGENT_COLUMN: Record<LedgerAgent['state'], BoardColumn> = {
  running: 'working',
  waiting: 'waiting',
  plan: 'checks',
  fixing: 'checks',
  done: 'idle',
  failed: 'error',
  stopped: 'idle',
};

/**
 * The lane key for an agent with its own card: the lane of its registered repo, else its launching session's lane (by sid),
 * else "No live session". Nothing is read from its task.
 */
function laneOfAgent(agent: LedgerAgent, parentLane: string | null): string {
  return (agent.repo ? laneOf(agent.cwd ?? '', agent.repo) : null) || parentLane || NO_PARENT;
}

// a story review is asked on committed work: pushed with no PR is Ready to ship, an open PR is PR open, else Ready
function reviewColumn(ctx: BuildContext, agent: LedgerAgent, trees: WorktreeFacts[]): BoardColumn {
  return readyColumn(
    readyFactsFor(
      ctx.facts.review,
      {
        repo: agent.repo ?? null,
        branch: agent.result?.branch ?? agent.branch ?? null,
        typedPr: agent.result?.pr,
        reviewed: {
          commit: agent.result?.commit,
          tipOf: ctx.facts.looks.tipOf,
          movedPast: ctx.facts.looks.movedPast,
        },
      },
      trees,
      ctx.nowMs,
    ),
  );
}

/** The column of an agent's card, before a gate moves it to Checks. */
export function agentColumn(
  ctx: BuildContext,
  agent: LedgerAgent,
  finishedIn: BoardColumn | null,
  trees: WorktreeFacts[],
): BoardColumn {
  if (agent.review) {
    return reviewColumn(ctx, agent, trees);
  }
  // a research run still out finding something is Thinking, not Working with the authors (once finished it is Research)
  if (agent.kind === 'research' && agent.state === 'running') {
    return 'thinking';
  }
  // parked on your story review is Ready, not Waiting. A finished agent's column is finishedColumn's: Done when it made
  // something or nothing was asked, Research when it only looked, Error when it failed
  return finishedIn ?? AGENT_COLUMN[agent.state];
}

export type EditorView = { lane: string; view: BoardSession };

interface Parent {
  card: BoardCard | null;
  voice: PinnedVoice | null;
  editor: EditorView | undefined;
  session: BoardSession | undefined;
}

/** The session an agent was started from: on a card, the pinned voice session or an editor's. */
export function parentOf(
  agent: LedgerAgent,
  cardsBySid: Map<string, BoardCard>,
  pin: PinnedVoice | null,
  editorViews: EditorView[],
): Parent {
  const card = cardsBySid.get(agent.sid) || null;
  const voice = pin && pin.view.id.startsWith(agent.sid) ? pin : null;
  const editor = editorViews.find((one) => one.view.id.startsWith(agent.sid));
  const session =
    card?.sessions.find((one) => one.id.startsWith(agent.sid)) ?? voice?.view ?? editor?.view;
  return { card, voice, editor, session };
}

/** What `agentCard` reads: the agent and everything decided about it before its card is made. */
interface AgentCardOptions {
  agent: LedgerAgent;
  view: BoardAgent;
  column: BoardColumn;
  parent: Parent;
  active: Date | null;
  finishedIn: BoardColumn | null;
  pending: PendingReview | null;
}

const parentLaneOf = (parent: Parent): string | null =>
  parent.card?.lane ?? parent.voice?.lane ?? parent.editor?.lane ?? null;

const showsOutcome = (agent: LedgerAgent, view: BoardAgent): boolean =>
  agent.state === 'waiting' ||
  isFinished(agent) ||
  view.gate?.kind === 'fixing' ||
  view.gate?.kind === 'plan';

// a parent session's own run has no name worth showing: it is titled by its session
const agentTitle = (agent: LedgerAgent, parent: Parent): string =>
  isSelfName(agent.name) ? (parent.session?.title ?? agent.name) : agent.name;

const agentSince = (agent: LedgerAgent, active: Date | null): string | null =>
  (isFinished(agent) ? active : agent.ended || agent.started)?.toISOString() ?? null;

// a commit waiting on your review: Review and Build story work on its branch's worktree
const reviewOf = (
  finishedIn: BoardColumn | null,
  pending: PendingReview | null,
): Pick<BoardCard, 'review'> =>
  (finishedIn === 'ready' || finishedIn === 'ship') && pending
    ? { review: { branch: pending.branch, path: pending.path } }
    : {};

// moved past the commit with no run behind the tip: Record as fix
const outsideOf = (
  agent: LedgerAgent,
  finishedIn: BoardColumn | null,
  pending: PendingReview | null,
): Pick<BoardCard, 'outside'> =>
  finishedIn === 'working' && pending?.outside && agent.repo
    ? {
        outside: {
          sha: pending.tip,
          branch: pending.branch,
          repo: agent.repo,
          path: pending.path,
        },
      }
    : {};

/** An agent's own card, for one that did not join another. */
export function agentCard({
  agent,
  view,
  column,
  parent,
  active,
  finishedIn,
  pending,
}: AgentCardOptions): BoardCard {
  return {
    id: agentWorkKey(agent.sid, agent.name),
    kind: 'agent',
    title: agentTitle(agent, parent),
    repo: null,
    branch: null,
    lane: laneOfAgent(agent, parentLaneOf(parent)),
    column: view.gate ? 'checks' : column,
    detail: showsOutcome(agent, view) ? view.outcome : view.task,
    since: agentSince(agent, active),
    pr: null,
    story: null,
    building: null,
    sessions: [],
    agents: [view],
    // the pinned voice session is named for what it is, not by its tab's title
    parent: parent.voice ? 'Voice session' : (parent.session?.title ?? null),
    focus_session: parent.session?.id ?? null,
    can_focus: parent.session?.focus ?? false,
    listening: null,
    build: null,
    ...reviewOf(finishedIn, pending),
    ...outsideOf(agent, finishedIn, pending),
  };
}

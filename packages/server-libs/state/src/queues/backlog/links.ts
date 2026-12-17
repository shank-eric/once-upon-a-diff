/**
 * What a started backlog item is being worked by, found from three places (the `start` event only says a branch and
 * who started it, `by`):
 *
 *   worktrees   any git worktree on that branch, in the checkouts the board knows for the item's repo
 *   sessions    any live session on that branch, or working inside such a worktree
 *   agent       the registered agent whose run names the item (phase/index.ts), with its latest
 *               progress beat. Never guessed from `by`, a worktree folder's name or the agent's task text
 *
 * and whether the branch's work has merged. An open item with a run is linked by the agent alone (`agentLinks`). The
 * one place for those rules. Pure: board.ts gathers the facts.
 */
import { repoKey } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import { parseWorktreeEntries } from '@once-upon-a-diff/adapters/git';
import { shownState, type LedgerAgent } from '../../records/agents/ledger.ts';
import type { BacklogItem } from './types.ts';
import { runIsOpen } from '../../records/agents/events.ts';
import { workAgent } from './phase/index.ts';

/** One checkout of a repo, as `git worktree list --porcelain` gives it. */
export interface Worktree {
  path: string;
  /** the branch checked out there, null when detached */
  branch: string | null;
  /** the repo's main checkout, which a card's stored path never makes its own (set where the lists of each checkout are joined) */
  main?: boolean;
}

/** The worktrees in `git worktree list --porcelain` output (worktrees.ts has the fuller parse). */
export function parseWorktrees(text: string): Worktree[] {
  return parseWorktreeEntries(text).map((entry) => ({ path: entry.path, branch: entry.branch }));
}

interface LinkSession {
  id: string;
  title: string;
  cwd: string;
  repo: string | null;
  branch: string | null;
}

export interface LinkFacts {
  /** the worktrees of the checkouts known for each repo (key: the repo, lowercase) */
  worktrees: Map<string, Worktree[]>;
  sessions: LinkSession[];
  agents: LedgerAgent[];
  /**
   * whether the repo's branch has merged (a merged PR the board knows of, or its commits are in the main checkout's
   * branch): null when not, else when it did (ms; null inside when that isn't known)
   */
  merged: (repo: string | null, branch: string) => { at: number | null } | null;
}

const insideOf = (dir: string, parent: string): boolean =>
  dir === parent || dir.startsWith(parent + path.sep);

/** The link for an open item a run names: the agent only (a branch comes with a `start`). */
export function agentLinks(
  item: BacklogItem,
  facts: Pick<LinkFacts, 'agents'>,
): BoardStartedLinks | null {
  const agent = item.state === 'open' ? workAgent(item, facts.agents) : null;
  if (!agent) {
    return null;
  }
  return {
    worktrees: [],
    sessions: [],
    agent: agentLink(agent),
    merged: false,
    merged_at: null,
    active: runIsOpen(agent),
  };
}

function agentLink(agent: LedgerAgent): NonNullable<BoardStartedLinks['agent']> {
  return {
    name: agent.name,
    state: shownState(agent),
    beat: agent.beat ?? null,
    outcome: agent.outcome,
    ended_at: agent.ended ? agent.ended.toISOString() : null,
  };
}

/** What is working a started item. `active` says there is something to show past the day: unmerged, with a link. */
export function startedLinks(item: BacklogItem, facts: LinkFacts): BoardStartedLinks | null {
  const branch = item.branch;
  if (item.state !== 'started' || !branch) {
    return null;
  }
  const worktrees = (facts.worktrees.get(repoKey(item.repo)) ?? [])
    .filter(
      (tree) =>
        tree.branch === branch || (!!item.worktree && tree.path === item.worktree && !tree.main),
    )
    .map((tree) => ({ path: tree.path, name: path.basename(tree.path) }));
  const sessions = facts.sessions
    .filter(
      (session) =>
        (item.repo ? sameRepo(session.repo, item.repo) : !session.repo) &&
        (session.branch === branch || worktrees.some((tree) => insideOf(session.cwd, tree.path))),
    )
    .map((session) => ({ id: session.id, title: session.title }));
  const agent = workAgent(item, facts.agents);
  const merged = facts.merged(item.repo, branch);
  const linked = worktrees.length > 0 || sessions.length > 0 || !!agent;
  return {
    worktrees,
    sessions,
    agent: agent ? agentLink(agent) : null,
    merged: !!merged,
    merged_at: merged?.at ? new Date(merged.at).toISOString() : null,
    active: linked && !merged,
  };
}

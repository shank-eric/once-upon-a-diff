/** Finding a worktree by branch, and who is working in one. */
import { agentId } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BoardWorktree } from '@once-upon-a-diff/contracts/types';
import { isOpenRunState, type RunState } from '@once-upon-a-diff/terms/run-states';
import { real } from './worktree-parse.ts';

/** The agent states that count as open: an agent is registered in the agent registry, which this folder doesn't import, so it names the few fields it reads. */
interface RegisteredAgent {
  sid: string;
  name: string;
  state: RunState;
  cwd?: string | null;
  repo?: string | null;
  branch?: string | null;
}
const inside = (dir: string, parent: string): boolean =>
  dir === parent || dir.startsWith(parent + path.sep);

/** The worktree on a repo's branch, if any. */
export function findTree<T extends { repo: string | null; branch: string | null }>(
  trees: T[],
  repo: string,
  branch: string,
): T | undefined {
  return trees.find((one) => !!one.repo && sameRepo(one.repo, repo) && one.branch === branch);
}

/** Whether an agent registered the worktree's branch (and its repo, when both name one). */
const isOnBranch = (
  agent: RegisteredAgent,
  tree: { repo: string | null; branch: string | null },
): boolean =>
  !!tree.branch &&
  agent.branch === tree.branch &&
  (!agent.repo || !tree.repo || sameRepo(agent.repo, tree.repo));

/**
 * Who is working in a worktree: live sessions whose folder is in it, and open registered agents whose cwd is in it or
 * whose registered repo and branch are the worktree's (an agent is registered from the launcher's folder, so its cwd
 * is often the main checkout). Each by id; nothing is matched by name or task text. A worktree something works in is
 * never cleaned up. An agent's id is `<sid8>:<name>`.
 */
export function workingIn(
  dir: string,
  sessions: { id: string; title: string; cwd: string }[],
  agents: RegisteredAgent[],
  tree: { repo: string | null; branch: string | null } = { repo: null, branch: null },
): BoardWorktree['in_use'] {
  const within = (cwd: string): boolean =>
    [dir, real(dir)].some((one) => inside(cwd, one) || inside(real(cwd), one));
  const who: BoardWorktree['in_use'] = sessions
    .filter((session) => within(session.cwd))
    .map((session) => ({ kind: 'session', id: session.id, label: session.title }));
  for (const agent of agents) {
    if (!isOpenRunState(agent.state)) {
      continue;
    }
    if (isOnBranch(agent, tree) || (!!agent.cwd && within(agent.cwd))) {
      who.push({ kind: 'agent', id: agentId(agent.sid, agent.name), label: agent.name });
    }
  }
  return who.filter(
    (one, index) =>
      who.findIndex((other) => other.kind === one.kind && other.id === one.id) === index,
  );
}

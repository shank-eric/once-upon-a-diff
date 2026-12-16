import path from 'node:path';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { liveSessions } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { PrWatcher } from './stages/pr-watcher.ts';
import { workingIn } from './worktrees/worktrees.ts';
import type { WorktreeFacts } from './worktrees/worktrees.ts';
import { prOfFacts } from './stages/worktrees.ts';

export async function cleanContext(
  ctx: { home: string; review: PrWatcher },
  sessionsDir: string,
  facts: WorktreeFacts,
  clock: () => number,
) {
  const sessions = (await liveSessions(sessionsDir)).map((session) => ({
    id: session.session,
    title: session.name ?? path.basename(session.cwd),
    cwd: session.cwd,
  }));
  const { agents } = readAgents(ctx.home);
  return {
    inUse: workingIn(facts.path, sessions, agents, facts),
    pr: prOfFacts(ctx.review, facts, clock()),
  };
}

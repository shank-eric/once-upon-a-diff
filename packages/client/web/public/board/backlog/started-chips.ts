/** The chips on a started backlog card: where the work is, from what the bridge linked to it (state/src/queues/backlog/backlog-links.ts). */
import type { BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import { isWorkingRunState } from '/assets/terms/run-states.ts';

/** What a linked registered agent is doing, in a few words: its beat while it runs, "tried" when it failed or stopped. */
export function agentChip(agent: NonNullable<BoardStartedLinks['agent']>): string {
  const beat = agent.beat;
  const open = isWorkingRunState(agent.state);
  if (agent.state === 'running') {
    return beat ? `${agent.name} ${beat.n}/${beat.of} ${beat.step}` : `${agent.name} running`;
  }
  if (agent.state === 'waiting') {
    return `${agent.name} waiting on you`;
  }
  if (open) {
    return `${agent.name} ${agent.state === 'plan' ? 'plan ready' : 'fixing'}`;
  }
  return agent.state === 'done' ? `${agent.name} done` : `tried by ${agent.name} (${agent.state})`;
}

/** The chips on an open backlog card a registered agent names: the agent, and a note when it is back in Backlog. */
export function agentOnlyChips(agent: { links: BoardStartedLinks; tried: boolean }): string[] {
  return agent.links.agent ? [agentChip(agent.links.agent)] : [];
}

/** The chip on a card that waits for another card: its title, cut at 40 characters; "ships after" once that card is released for review. */
export function waitsChip(other: { title: string; released?: true }): string {
  const title = other.title.length > 40 ? `${other.title.slice(0, 39)}…` : other.title;
  return `${other.released ? 'ships after' : 'waits for'} ${title}`;
}

function sessionChips(
  startedOn: string | null,
  links: BoardStartedLinks | null | undefined,
): string[] {
  const titles = [
    ...(startedOn ? [startedOn] : []),
    ...(links?.sessions ?? []).map((session) => session.title),
  ];
  return [...new Set(titles)].map((title) => `session ${title}`);
}

/** Plain-text chips, in the order they read: the branch, then what is working it or that it merged. */
export function startedChips(started: {
  branch: string | null;
  on: string | null;
  links?: BoardStartedLinks | null;
}): string[] {
  const links = started.links;
  return [
    `started on ${started.branch}`,
    ...(links?.merged ? ['merged'] : []),
    ...(links?.agent ? [agentChip(links.agent)] : []),
    ...(links?.worktrees ?? []).map((tree) => `worktree ${tree.name}`),
    ...sessionChips(started.on, links),
  ];
}

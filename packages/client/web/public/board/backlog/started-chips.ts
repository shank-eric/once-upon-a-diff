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

/** Plain-text chips, in the order they read: the branch, then what is working it or that it merged. */
export function startedChips(started: {
  branch: string | null;
  on: string | null;
  links?: BoardStartedLinks | null;
}): string[] {
  const chips = [`started on ${started.branch}`];
  const links = started.links;
  if (links?.merged) {
    chips.push('merged');
  }
  const agent = links?.agent;
  if (agent) {
    chips.push(agentChip(agent));
  }
  for (const tree of links?.worktrees ?? []) {
    chips.push(`worktree ${tree.name}`);
  }
  const titles = [
    ...(started.on ? [started.on] : []),
    ...(links?.sessions ?? []).map((session) => session.title),
  ];
  for (const title of [...new Set(titles)]) {
    chips.push(`session ${title}`);
  }
  if (!agent && !(links?.worktrees.length ?? 0) && !titles.length && !links?.merged) {
    chips.push('no session yet');
  }
  return chips;
}

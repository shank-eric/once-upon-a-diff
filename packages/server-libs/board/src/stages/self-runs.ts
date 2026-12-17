/* A session that registered a self run and has none open is not placed by its branch (isStray). */
import { isSelfName } from '@once-upon-a-diff/terms/ids';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';

/** The sessions (first 8 of the id) that have registered a run of their own, and those with one open now. */
export function selfSessions(agents: LedgerAgent[]): {
  registered: Set<string>;
  open: Set<string>;
} {
  const registered = new Set<string>();
  const open = new Set<string>();
  for (const agent of agents) {
    if (isSelfName(agent.name)) {
      registered.add(agent.sid);
      if (runIsOpen(agent)) {
        open.add(agent.sid);
      }
    }
  }
  return { registered, open };
}

export function openSessions(agents: LedgerAgent[]): Set<string> {
  return new Set(
    agents
      .filter(
        (agent) =>
          runIsOpen(agent) &&
          (agent.kind === 'author' || agent.role === 'author' || agent.role === 'fixer'),
      )
      .map((agent) => agent.sid),
  );
}

/** An empty `liveSids` is a scan that found nothing, not proof that every session left. */
export function endGoneSelfRuns(agents: LedgerAgent[], liveSids: string[]): LedgerAgent[] {
  if (!liveSids.length) {
    return agents;
  }
  const live = new Set(liveSids);
  return agents.map((agent) =>
    isSelfName(agent.name) && runIsOpen(agent) && !live.has(agent.sid)
      ? {
          ...agent,
          state: 'stopped',
          review: false,
          ended: agent.lastEvent ?? agent.started,
          outcome: agent.outcome ?? 'its session ended',
        }
      : agent,
  );
}

/** Where a session's work is: the card its runs name, and that card's repo and branch. `open`: a run still open placed it. */
export interface SessionHome {
  card: string;
  repo: string | null;
  branch: string;
  open: boolean;
}

function openCardsBySession(agents: LedgerAgent[]): Map<string, Set<string>> {
  const open = new Map<string, Set<string>>();
  for (const agent of agents) {
    if (agent.card && runIsOpen(agent)) {
      open.set(agent.sid, (open.get(agent.sid) ?? new Set()).add(agent.card));
    }
  }
  return open;
}

function startedCardsBySession(
  agents: LedgerAgent[],
): Map<string, { card: string; time: number }[]> {
  const started = new Map<string, { card: string; time: number }[]>();
  for (const agent of agents) {
    for (const run of [...(agent.earlier ?? []), agent]) {
      if (run.card) {
        const time = run.started?.getTime() ?? 0;
        started.set(run.sid, [...(started.get(run.sid) ?? []), { card: run.card, time }]);
      }
    }
  }
  return started;
}

/** The cards each session's runs name: the ones its open runs name, and every carded run in start order (a tie keeps ledger order). */
function cardsBySession(agents: LedgerAgent[]): {
  open: Map<string, Set<string>>;
  started: Map<string, { card: string; time: number }[]>;
} {
  return { open: openCardsBySession(agents), started: startedCardsBySession(agents) };
}

/** A run's claim outlives its finish: only a newer run on another card, or the card landing or dropping, ends it. */
export function sessionHomes(
  agents: LedgerAgent[],
  items: BacklogItem[],
): Map<string, SessionHome> {
  const { open, started } = cardsBySession(agents);
  const stored = new Map(items.map((item) => [item.id, item]));
  type Placeable = BacklogItem & { branch: string };
  const homeOf = (item: Placeable, isOpen: boolean): SessionHome => ({
    card: item.id,
    repo: item.repo,
    branch: item.branch,
    open: isOpen,
  });
  const withBranch = (card: string): Placeable | undefined => {
    const item = stored.get(card);
    return item?.branch ? { ...item, branch: item.branch } : undefined;
  };
  const openHome = (cards: Set<string>): SessionHome | null => {
    const placed: SessionHome[] = [];
    for (const card of cards) {
      const item = withBranch(card);
      if (item && !isClosed(item)) {
        placed.push(homeOf(item, true));
      }
    }
    return placed.length === 1 ? placed[0] : null;
  };
  const claimOf = (sid: string): SessionHome | null => {
    const runs = [...(started.get(sid) ?? [])].sort((first, second) => first.time - second.time);
    for (const { card } of runs.reverse()) {
      const item = withBranch(card);
      if (item) {
        return isClosed(item) ? null : homeOf(item, false);
      }
    }
    return null;
  };
  const homes = new Map<string, SessionHome>();
  for (const sid of new Set([...open.keys(), ...started.keys()])) {
    const cards = open.get(sid);
    const home = cards?.size ? openHome(cards) : claimOf(sid);
    if (home) {
      homes.set(sid, home);
    }
  }
  return homes;
}

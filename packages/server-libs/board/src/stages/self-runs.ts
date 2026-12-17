/*
 * A parent session's own runs (`agent start --self`, named `self-XXXXXX`) and what the board does with them. A session that has
 * registered one is a registered session: the board no longer guesses its card from its branch (it sits on no landed or
 * ready card), shows it Thinking while it is busy with no run open, and shows a run whose session is gone as stopped. A busy
 * session of any kind with no author or fixer run open under its id is Thinking too, unless it sits on a work card (place-sessions.ts). Pure.
 */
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

/**
 * The sessions (first 8 of the id) with a work run open now: an author or a fixer (kind author), work on a card. A subagent
 * shares its parent's sid, so a research or helper run (or a critic or storyteller) under it is no work of the session's own.
 */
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

/**
 * The agents with each open run of a session that is gone shown stopped, at its last sign of life (the board never writes, so a
 * session that comes back, the same id, simply has its run open again). `liveSids` is the first 8 of each live session's id;
 * an empty list is a scan that found nothing, not proof that every session left, so it changes nothing.
 */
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

/**
 * Where each session (first 8 of the id) does its work, by the cards its runs name, so a session in a checkout on the default
 * branch (or on a branch with no work) is placed with its card's branch instead of its own. A session with a run open now is
 * placed by the card its open runs name (any kind, a parked one too; an uncarded run is ignored), and never by a finished run: with
 * two such cards that give a place, or none, it has no entry and keeps its own branch. With none open, by the card its latest
 * STARTED carded run named, however long ago (a run names its card for good: finishing it does not end the claim, a newer run on
 * another card does, and so does that card landing or being dropped, which no older card takes over). A card no stored item names
 * (`card backfill` stores the ones older runs made) or with no branch (a helper's implicit card) is skipped as no card. `open` says
 * which placed it: a home a finished run gave is only a claim the board may list (`decidesColumn`). Pure.
 */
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

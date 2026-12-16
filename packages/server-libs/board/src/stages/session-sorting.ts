/** What one build's sorting of the live sessions shares, and the steps that look at one session. */
import path from 'node:path';
import type { SourceStatus } from '@once-upon-a-diff/adapters/status-source';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { BoardCard, BoardSession, BoardStatus } from '@once-upon-a-diff/contracts/types';
import { laneOf } from './lanes.ts';
import type { BuildContext, PinnedVoice, SessionView, Work } from './types.ts';
import type { selfSessions, SessionHome } from './self-runs.ts';
import type { Launched } from './dispatching.ts';
import type {
  ClaimedSession,
  LiveFacts,
  SeenSession,
  SessionFacts,
  SessionLearned,
} from './sessions.ts';

/** What one build's sorting of the live sessions shares: its facts, what it remembers and where each session went. */
export interface Sorting {
  ctx: BuildContext;
  live: LiveFacts;
  facts: SessionFacts;
  works: Map<string, Work>;
  seen: Map<string, SeenSession>;
  researchMs: number;
  own: ReturnType<typeof selfSessions>;
  withRun: Set<string>;
  launched: Map<string, Launched>;
  homes: Map<string, SessionHome>;
  editorSessions: Set<string | null | undefined>;
  quietViews: BoardSession[];
  pin: { found: PinnedVoice | null };
  blankViews: { lane: string; view: BoardSession }[];
  editorViews: { lane: string; view: BoardSession }[];
  sessionCards: BoardCard[];
  // the session cards that sit on a stored card's branch because the session's runs name that card, by the card's id
  joinedCards: Map<BoardCard, string>;
  claimed: ClaimedSession[];
  repoBySession: Map<string, string | null>;
  next: Map<string, SeenSession>;
  learned: SessionLearned[];
}

/** One live session as it is placed. */
export interface One {
  session: LiveSession;
  view: SessionView;
  entry: SeenSession;
  tracked: SeenSession | undefined;
  restedAt: number | null;
  status: BoardStatus;
  repo: string | null;
  branch: string | null;
  claim?: SessionHome;
}

const statusOf = (known: SourceStatus | undefined, session: LiveSession): BoardStatus =>
  known?.status || (session.status === 'busy' ? 'working' : 'idle');

const sessionSince = (
  session: LiveSession,
  tracked: SeenSession | undefined,
  status: BoardStatus,
  nowMs: number,
): number => {
  if (!tracked) {
    return session.statusAt || session.startedAt || nowMs;
  }
  return tracked.status === status ? tracked.since : nowMs;
};

// a session that was Thinking and is now at rest is in Research until the timer a finished research agent has runs out
function restedAtOf(
  session: LiveSession,
  status: BoardStatus,
  tracked: SeenSession | undefined,
  nowMs: number,
): number | null {
  const resting = status === 'idle' || status === 'done';
  if (!resting || session.status === 'busy') {
    return null;
  }
  return tracked?.thought ? (session.statusAt ?? nowMs) : (tracked?.restedAt ?? null);
}

/** A session's status and since when, against what the last build knew of it, and when it went to rest. */
export function trackSession(
  sort: Sorting,
  session: LiveSession,
): {
  status: BoardStatus;
  tracked: SeenSession | undefined;
  entry: SeenSession;
  restedAt: number | null;
} {
  const { nowMs } = sort.ctx;
  const status = statusOf(sort.live.known.get(session.session), session);
  const tracked = sort.next.get(session.session) ?? sort.seen.get(session.session);
  const since = sessionSince(session, tracked, status, nowMs);
  const restedAt = restedAtOf(session, status, tracked, nowMs);
  const entry: SeenSession = { status, since, thought: false, restedAt };
  sort.next.set(session.session, entry);
  return { status, tracked, entry, restedAt };
}

/** A registered session with no run open sits on no work's card: its runs say where its work is. */
export function isStray(sort: Sorting, session: LiveSession): boolean {
  const sid = session.session.slice(0, 8);
  return sort.own.registered.has(sid) && !sort.own.open.has(sid);
}

const sessionTitle = (sort: Sorting, session: LiveSession): string =>
  sort.facts.titles.get(session.session) || session.name || path.basename(session.cwd);

const restedAtIso = (session: LiveSession): string | null =>
  session.status !== 'busy' && session.statusAt ? new Date(session.statusAt).toISOString() : null;

/** The session's card view, with the lines the status source and the status lines have for it. */
export function sessionViewOf(
  sort: Sorting,
  session: LiveSession,
  status: BoardStatus,
  branch: string | null,
): SessionView {
  const extra = sort.live.known.get(session.session);
  const since = sort.next.get(session.session)?.since ?? Date.now();
  return {
    card: {
      id: session.session,
      title: sessionTitle(sort, session),
      cwd: session.cwd,
      branch,
      status,
      detail: extra?.detail || null,
      since: new Date(since).toISOString(),
      source: 'registry',
      // a session can be raised only when iTerm knows its tab (a session in another terminal has none)
      focus: extra?.tab === true,
      context: sort.facts.statusLines.context.get(session.session) ?? null,
      rested_at: restedAtIso(session),
      ...(sort.live.trusted && status === 'working' && isStray(sort, session)
        ? { thinking: true as const }
        : {}),
    },
  };
}

/** Sets the session aside when it is an editor's, one that listens, or the voice session: true when it is on no card. */
export function setAside(sort: Sorting, one: One): boolean {
  const { session, view, repo } = one;
  const voiceFiles = sort.facts.voiceFiles;
  const voiced = !!voiceFiles && session.session === voiceFiles.session;
  if (sort.editorSessions.has(session.session) && !voiced) {
    sort.editorViews.push({ lane: laneOf(session.cwd, repo), view: view.card });
    return true;
  }
  if (sort.facts.quiet.has(session.session) && !voiced) {
    sort.quietViews.push(view.card);
    return true;
  }
  if (voiced) {
    sort.pin.found = {
      view: view.card,
      lane: laneOf(session.cwd, repo),
      repo,
      busy: session.status === 'busy',
    };
    return true;
  }
  return false;
}

export interface Placement {
  repo: string | null;
  branch: string | null;
  placed: { repo: string | null; branch: string; card: string } | undefined;
}

/** Records a session that ended as a card or on a work, with what the card keeper (learned.ts) needs. */
export function learn(
  sort: Sorting,
  { session, view }: One,
  where: Pick<Placement, 'repo' | 'branch'>,
  workKey: string | null,
): void {
  sort.learned.push({
    session: session.session,
    title: view.card.title,
    cwd: session.cwd,
    repo: where.repo,
    repoAnswered: sort.ctx.facts.git.repoAnswered(session.cwd),
    branch: where.branch,
    workKey,
    hasRun: sort.withRun.has(session.session.slice(0, 8)),
  });
}

/** A session at rest after thinking is in Research until the finished-agent timer runs out, unless it has runs of its own. */
export function isResearching(sort: Sorting, { session, restedAt }: One): boolean {
  const sid = session.session.slice(0, 8);
  const rested = restedAt !== null && restedAt + sort.researchMs > sort.ctx.nowMs;
  return sort.live.trusted && rested && !sort.withRun.has(sid) && !sort.launched.has(sid);
}

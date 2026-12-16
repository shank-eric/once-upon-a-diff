/**
 * The live sessions: what the registry, the status source and the transcripts say of them, and which card
 * each goes on. A session on a branch of its own, or whose runs name a card on one, joins that branch's work (works.ts); a
 * session standing alone is a card of its own (cards.ts); the voice session is pinned above the columns; an editor's session is in
 * the editors strip alone; a session that only listens is shown in the Listeners lane; one with no prompt yet is a chip in the Blank strip.
 */
import path from 'node:path';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { readStatusLines } from '@once-upon-a-diff/adapters/claude-sessions/statusline';
import { ctlReady, readVoice } from '@once-upon-a-diff/adapters/larmor';
import { Listening, type Listener } from '@once-upon-a-diff/core/features/listeners/service';
import { adoptHandlers, listeningOnly, parentMap } from '../listeners/board-view.ts';
import { type SourceStatus, type StatusSource } from '@once-upon-a-diff/adapters/status-source';
import { type LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type {
  BoardCard,
  BoardData,
  BoardSession,
  BoardStatus,
} from '@once-upon-a-diff/contracts/types';
import type { BuildContext, PinnedVoice } from './types.ts';
import { endGoneSelfRuns, type SessionHome } from './self-runs.ts';
import { endDeadRuns, runsToJudge } from './dead-runs.ts';
import type { Launched } from './dispatching.ts';

/** What the registry and the status source say of the live sessions and the agents. */
export interface LiveFacts {
  picked: { name: StatusSource['name']; warning: string | null };
  live: LiveSession[];
  /** each session's status from the status source, by session id */
  known: Map<string, SourceStatus>;
  /** each live session's branch and repo, in the order of `live` */
  branches: (string | null)[];
  repos: (string | null)[];
  agents: LedgerAgent[];
  /** the registered editors, not among the agents */
  editors: LedgerAgent[];
  /** the scan is sound: the registry folder read, and no file it could not use whose pid runs (a session may be missing from `live`) */
  trusted: boolean;
}

/** Reads the registry's live sessions, their statuses, branches and repos, and the registered agents. */
export async function readLive(
  ctx: BuildContext,
  liveness: SubagentLiveness,
  registry: { agents: LedgerAgent[]; editors: LedgerAgent[] },
): Promise<LiveFacts> {
  const { settings, nowMs } = ctx;
  const { live, known, branches, repos, trusted, warning, sourceName } = ctx.facts.sessions;
  const picked = { name: sourceName, warning };
  const { agents: registered, editors } = registry;
  // a self run of a session that is gone is shown stopped (self-runs.ts); an unusable registry scan changes nothing, and
  // neither does one with a file it could not use whose pid runs (its session may be that one: unknown, not gone)
  const gone = trusted
    ? endGoneSelfRuns(
        registered,
        live.map((session) => session.session.slice(0, 8)),
      )
    : registered;
  // a work run whose subagent transcript has been silent for QUIET_MS is shown dead (dead-runs.ts); no transcript found, no change
  const agents = endDeadRuns(
    gone,
    await liveness.lastWrite(settings.projectsDir, runsToJudge(gone), nowMs),
    nowMs,
  );
  return { picked, live, known, branches, repos, agents, editors, trusted };
}

/** What else is known of the live sessions: who listens, the voice session, blank sessions, titles and usage. */
export interface SessionFacts {
  /** the live listeners (each a running `once-upon wait`), the process parents `ps` knows, and which session each pid is */
  waits: Listener[];
  parents: Map<number, number>;
  sessionByPid: Map<number, string>;
  /** sessions that listen: shown in the Listeners lane alone, each with whether it is busy there */
  quiet: Map<string, boolean>;
  voiceFiles: ReturnType<typeof readVoice>;
  /** whether Larmor's checkout can run voice_ctl and answered */
  voiceReady: boolean;
  /** the sessions Start voice may type into (same gate as `voiceReady`) */
  voiceStart: BoardData['voice_start'];
  voicePaused: boolean;
  /** sessions with no prompt yet, at rest: the Blank strip */
  blankIds: Set<string>;
  /** each session's own title from its transcript */
  titles: Map<string, string>;
  statusLines: Awaited<ReturnType<typeof readStatusLines>>;
}

/** What the Board keeps between builds that the session stage writes to. */
export interface Trackers {
  /** the session each listener's wait ran in ({consumer: session}), for the handling beat its wait leaves behind */
  listenerSessions: Map<string, string>;
}

export async function readSessionFacts(
  ctx: BuildContext,
  { live, known, agents }: LiveFacts,
  trackers: Trackers,
): Promise<SessionFacts> {
  const { settings, nowMs } = ctx;
  // a session that listens is shown in the Listeners lane alone, not as a card too (busy or not)
  const waits = new Listening(ctx.home).live(nowMs);
  const parents = waits.length ? await parentMap() : new Map<number, number>();
  const sessionByPid = new Map(live.map((one) => [one.pid, one.session]));
  adoptHandlers(waits, live, parents, sessionByPid, trackers.listenerSessions);
  const quiet = listeningOnly({ live, known, waits, parents, sessionByPid, agents });

  // the voice session is pinned above the columns, so it is on no card (its agents keep theirs)
  // voice and pause both come from one `voice_ctl status` (read before the build); null when Larmor cannot say, shown as off
  const { larmor, titles, statusLines } = ctx.facts.sessions;
  const voiceFiles = readVoice(larmor, nowMs);
  // Start and Stop need Larmor's checkout to run its voice_ctl, and its answer
  const voiceReady = !!larmor && !!settings.larmorDir && ctlReady(settings.larmorDir);

  // sessions with no prompt yet (new, or just cleared) that are at rest and would be cards of their own: the Blank strip
  const blankIds = new Set(
    [...ctx.facts.sessions.blankChecked].filter((session) => !quiet.has(session)),
  );
  // Start voice: the last voice session if it is still live, and each live session with whether it is at its prompt
  let voiceStart: BoardData['voice_start'] = null;
  if (voiceReady) {
    const candidates = live
      .filter((session) => !session.kind || session.kind === 'interactive')
      .map((session) => {
        const status = known.get(session.session)?.status;
        return {
          id: session.session,
          name: titles.get(session.session) || session.name || path.basename(session.cwd),
          idle: session.status !== 'busy' && (!status || status === 'idle' || status === 'done'),
        };
      });
    const last = larmor?.lastVoice;
    const lastLive = last ? candidates.find((one) => one.id === last.session) : undefined;
    voiceStart = { last: lastLive ? { id: lastLive.id, name: lastLive.name } : null, candidates };
  }
  return {
    waits,
    parents,
    sessionByPid,
    quiet,
    voiceFiles,
    voiceReady,
    voiceStart,
    voicePaused: !!larmor?.paused,
    blankIds,
    titles,
    statusLines,
  };
}

/**
 * What the board remembers of a session between builds: its status and since when, whether its last working build had it
 * Thinking (`thought`), and when it went idle after that (`restedAt`, ms): it is in Research until the finished-agent timer
 * runs out. Memory only, so a restart forgets it and the session just goes quiet.
 */
export interface SeenSession {
  status: BoardStatus;
  since: number;
  thought: boolean;
  restedAt: number | null;
}

/** A session that is a card or on a work, with what the card keeper (learned.ts) needs to give it a stored card. */
export interface SessionLearned {
  session: string;
  title: string;
  cwd: string;
  repo: string | null;
  /** whether the repo lookup answered in time (false: it is the last known one) */
  repoAnswered: boolean;
  branch: string | null;
  /** the work it is on, null when it stands alone */
  workKey: string | null;
  /** it has a run of its own open: its agent card is the card */
  hasRun: boolean;
}

/** Where each live session went: the cards of sessions standing alone, and the sessions set aside. */
export interface PlacedSessions {
  sessionCards: BoardCard[];
  /** the sessions that listen */
  quietViews: BoardSession[];
  /** the sessions that have had no prompt yet, with their lane */
  blankViews: { lane: string; view: BoardSession }[];
  /** an editor's session, in the editors strip and on no card: the parent its other agents (a critic, a helper) are "from" */
  editorViews: { lane: string; view: BoardSession }[];
  /** the voice session, pinned above the columns and on no card */
  pin: PinnedVoice | null;
  repoBySession: Map<string, string | null>;
  /** when each session entered its status, kept for the next build */
  seen: Map<string, SeenSession>;
  /** the agents each session launched, by the first 8 of its id (dispatching.ts) */
  launched: Map<string, Launched>;
  /** the session cards put on a stored card's branch by the card its session's runs name, by the card's id */
  joinedCards: Map<string, BoardCard>;
  claimed: ClaimedSession[];
  /** the sessions that ended as a card or on a work (not an editor, a listener, the voice session or a blank one) */
  learned: SessionLearned[];
}

/** A session on a card of its own that a finished run's claim names another card for (claimed.ts lists it there). */
export interface ClaimedSession {
  card: BoardCard;
  view: BoardSession;
  claim: SessionHome;
  repo: string | null;
  learned: SessionLearned;
}

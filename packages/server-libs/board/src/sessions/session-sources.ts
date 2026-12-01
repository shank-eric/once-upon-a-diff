/**
 * What the build reads of the live sessions that lives in the bridge's memory or needs a process: the registry's sessions, the
 * status source's answers (iTerm), the git branch and repo of each folder, voice_ctl's state, the voice lines, the blank
 * and titled sessions (their trackers keep what they read between builds) and the status line copies. Read once on the main
 * thread before the build (`loadSessionSources`), copied into `BuildFacts.sessions`: a stage reads this data and no live source.
 */
import { BlankSessions } from '@once-upon-a-diff/adapters/claude-sessions/blank-sessions';
import { SessionTitles } from '@once-upon-a-diff/adapters/claude-sessions/titles';
import { readStatusLines } from '@once-upon-a-diff/adapters/claude-sessions/statusline';
import {
  liveRegistry,
  registryNotice,
  type LiveSession,
} from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { readVoice, voiceLines, voiceState } from '@once-upon-a-diff/adapters/larmor';
import type { BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import type { SourceStatus, StatusSource } from '@once-upon-a-diff/adapters/status-source';
import { pickSource } from './sources.ts';
import type { BuildContext, GitReads } from '../stages/types.ts';

/** Is a session at rest (not busy, and its status line idle, done or not yet written): the blank strip looks only at these, and `stages/sessions.ts` keeps the quiet ones off it. */
export function isResting(session: LiveSession, status: string | undefined): boolean {
  return session.status !== 'busy' && (!status || status === 'idle' || status === 'done');
}

/** The live sessions' facts, as plain data. */
export interface SessionSources {
  /** the status source's name and the board's one warning line */
  sourceName: StatusSource['name'];
  warning: string | null;
  live: LiveSession[];
  /** the scan is sound: the registry folder read, and no file it could not use whose pid runs */
  trusted: boolean;
  /** each session's status from the status source, by session id */
  known: Map<string, SourceStatus>;
  /** each live session's branch and repo, in the order of `live` */
  branches: (string | null)[];
  repos: (string | null)[];
  /** voice_ctl's state, null when Larmor cannot say or is not set */
  larmor: Awaited<ReturnType<typeof voiceState>> | null;
  /** the pinned voice session's last lines (none unless it is live) */
  voiceLines: BoardVoiceLine[];
  /** sessions at rest and not the voice session whose transcript shows no prompt yet (a session that listens is left out by the build) */
  blankChecked: Set<string>;
  /** each session's own title from its transcript */
  titles: Map<string, string>;
  statusLines: ReturnType<typeof readStatusLines>;
}

/** What `loadSessionSources` reads with: the build's settings and clock, the git reads, the two trackers and the status source a test gives. */
export interface SessionSourceInput {
  home: string;
  nowMs: number;
  settings: BuildContext['settings'];
  git: GitReads;
  blank: BlankSessions;
  titles: SessionTitles;
  sourceOverride?: StatusSource;
}

/** Reads the live sessions and everything memory-bound about them, once, for the build. */
export async function loadSessionSources(input: SessionSourceInput): Promise<SessionSources> {
  const { home, nowMs, settings, git, blank, titles: titleTracker } = input;
  const status = input.sourceOverride
    ? { source: input.sourceOverride, warning: null }
    : pickSource(settings.it2Path, home);
  const { sessions: live, health, unknown } = await liveRegistry(settings.sessionsDir);
  const warning = [status.warning, registryNotice(health)].filter(Boolean).join(' ') || null;
  const [known, branches, repos] = await Promise.all([
    status.source.statuses(live),
    Promise.all(live.map((session) => git.branchOf(session.cwd, nowMs))),
    Promise.all(live.map((session) => git.repoOf(session.cwd))),
  ]);
  const larmor = settings.larmorDir ? await voiceState(settings.larmorDir) : null;
  const voiced = readVoice(larmor, nowMs)?.session;
  const blankChecked = new Set<string>();
  await Promise.all(
    live.map(async (session) => {
      const seen = known.get(session.session)?.status;
      if (
        isResting(session, seen) &&
        session.session !== voiced &&
        (await blank.isBlank(settings.projectsDir, session.session, session.cwd, nowMs))
      ) {
        blankChecked.add(session.session);
      }
    }),
  );
  const ids = new Set(live.map((session) => session.session));
  blank.keep(ids);
  const titles = new Map<string, string>();
  await Promise.all(
    live.map(async (session) => {
      const title = await titleTracker.titleOf(
        settings.projectsDir,
        session.session,
        session.cwd,
        nowMs,
      );
      if (title) {
        titles.set(session.session, title);
      }
    }),
  );
  titleTracker.keep(ids);
  // the voice session is pinned only while it is among the live sessions: its lines are asked then
  const pinned = !!voiced && ids.has(voiced);
  const lines =
    pinned && settings.larmorDir
      ? await voiceLines(settings.larmorDir, voiced, !!readVoice(larmor, nowMs)?.on)
      : [];
  return {
    sourceName: status.source.name,
    warning,
    live,
    trusted: health.folder === 'ok' && !unknown,
    known,
    branches,
    repos,
    larmor,
    voiceLines: lines,
    blankChecked,
    titles,
    statusLines: readStatusLines(home, ids, nowMs),
  };
}

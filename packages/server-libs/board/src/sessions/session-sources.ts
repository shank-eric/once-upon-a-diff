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
import type { AsyncReads } from '@once-upon-a-diff/adapters/stores/fs/files';
import type { BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import type { SourceStatus, StatusSource } from '@once-upon-a-diff/adapters/status-source';
import { hookWarning, pickSource } from './sources.ts';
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
  statusLines: Awaited<ReturnType<typeof readStatusLines>>;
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
  /** the registry and status line reads (a test gives slow ones) */
  reads?: AsyncReads;
}

/** The resting sessions (not the voice one) whose tab shows nothing yet. */
async function blankSessions(
  { blank, settings, nowMs }: SessionSourceInput,
  live: LiveSession[],
  known: Map<string, SourceStatus>,
  voiced: string | undefined,
): Promise<Set<string>> {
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
  return blankChecked;
}

async function sessionTitles(
  { titles: titleTracker, settings, nowMs }: SessionSourceInput,
  live: LiveSession[],
): Promise<Map<string, string>> {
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
  return titles;
}

/** The voice session's lines, asked only while it is among the live sessions (it is pinned then). */
async function pinnedVoiceLines(
  { settings, nowMs }: SessionSourceInput,
  larmor: SessionSources['larmor'],
  voiced: string | undefined,
  ids: Set<string>,
): Promise<BoardVoiceLine[]> {
  const larmorDir = settings.larmorDir;
  const pinned = !!voiced && ids.has(voiced);
  if (!pinned || !larmorDir) {
    return [];
  }
  return voiceLines(larmorDir, voiced, !!readVoice(larmor, nowMs)?.on);
}

/** Reads the live sessions and everything memory-bound about them, once, for the build. */
export async function loadSessionSources(input: SessionSourceInput): Promise<SessionSources> {
  const { home, nowMs, settings, git, blank, titles: titleTracker, reads } = input;
  const source = input.sourceOverride ?? pickSource(settings.it2Path, home, reads);
  const [{ sessions: live, health, unknown }, hookNotice] = await Promise.all([
    liveRegistry(settings.sessionsDir, reads),
    input.sourceOverride ? null : hookWarning(home, reads),
  ]);
  const warning = [hookNotice, registryNotice(health)].filter(Boolean).join(' ') || null;
  const [known, branches, repos] = await Promise.all([
    source.statuses(live),
    Promise.all(live.map((session) => git.branchOf(session.cwd, nowMs))),
    Promise.all(live.map((session) => git.repoOf(session.cwd))),
  ]);
  const larmor = settings.larmorDir ? await voiceState(settings.larmorDir) : null;
  const voiced = readVoice(larmor, nowMs)?.session;
  const blankChecked = await blankSessions(input, live, known, voiced);
  const ids = new Set(live.map((session) => session.session));
  blank.keep(ids);
  const titles = await sessionTitles(input, live);
  titleTracker.keep(ids);
  const lines = await pinnedVoiceLines(input, larmor, voiced, ids);
  return {
    sourceName: source.name,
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
    statusLines: await readStatusLines(home, ids, nowMs, reads),
  };
}

/** How long a build waits for the session sources before it uses the previous snapshot (57 s was seen under load). */
export const SESSION_SOURCES_BUDGET_MS = 5000;

/**
 * Keeps the last snapshot of the session sources and gives a build the previous one when a read runs past the budget. The
 * budget bounds the build's wait, and it can fire because the load's file reads are async (the registry, the hook files and the status lines). Still sync, and short:
 * the `existsSync` checks of `findIt2` (up to three) and of voice_ctl's state (two).
 * The slow read is not cancelled: it finishes in the background, becomes the next snapshot, and a build that starts meanwhile
 * joins it instead of starting a second. A joining build gets the first build's time and settings (a snapshot at most one
 * read old), not its own. The first build (no snapshot yet) waits for the read as it always did. A read that fails with a
 * snapshot in hand gives the snapshot and logs the error once per streak of failures, whether or not a build was waiting.
 * A read older than the budget (by the build's clock) is not joined: a new one starts.
 */
export class SessionSourcesKeeper {
  private last: SessionSources | null = null;
  private running: Promise<SessionSources> | null = null;
  private failing = false;
  private startedMs = 0;

  private readonly load: (input: SessionSourceInput) => Promise<SessionSources>;
  private readonly budgetMs: number;
  private readonly log: ((line: string) => void) | undefined;

  constructor(
    load: (input: SessionSourceInput) => Promise<SessionSources> = loadSessionSources,
    budgetMs = SESSION_SOURCES_BUDGET_MS,
    log?: (line: string) => void,
  ) {
    this.load = load;
    this.budgetMs = budgetMs;
    this.log = log;
  }

  async read(input: SessionSourceInput): Promise<SessionSources> {
    const previous = this.last;
    // the timer starts before the load does, so nothing the load does first can keep it from firing
    let timer: ReturnType<typeof setTimeout> | undefined;
    const overBudget = new Promise<SessionSources>((resolve) => {
      timer = setTimeout(() => resolve(previous!), this.budgetMs);
    });
    // a read the board gave up on (older than the budget, by the build clock) is not joined: it may never end
    if (this.running && input.nowMs - this.startedMs > this.budgetMs) {
      this.running = null;
    }
    const reading = (this.running ??= this.start(input));
    if (!previous) {
      // no snapshot to fall back on: wait for the read, as the build always did
      clearTimeout(timer);
      return reading;
    }
    try {
      return await Promise.race([reading.catch(() => previous), overBudget]);
    } finally {
      clearTimeout(timer);
    }
  }

  private start(input: SessionSourceInput): Promise<SessionSources> {
    this.startedMs = input.nowMs;
    const reading = this.load(input).then((sources) => {
      this.last = sources;
      this.failing = false;
      return sources;
    });
    const settled = (error?: unknown) => {
      if (this.running === reading) {
        this.running = null;
      }
      if (error !== undefined && this.last && !this.failing) {
        this.failing = true;
        const why = error instanceof Error ? error.message : String(error);
        this.log?.(`session sources read failed, the board keeps the previous snapshot: ${why}`);
      }
    };
    reading.then(() => settled(), settled);
    return reading;
  }
}

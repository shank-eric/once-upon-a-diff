/*
 * `once-upon compact` (and `doctor --fix`): the logs only grow, so this rewrites three of them smaller. Each is replaced through adapters'
 * `replaceLog` (under the file's lock, nothing appended meanwhile is lost; the latest old log is kept beside it as
 * `<file>.<yyyymmdd>.bak`), and what goes out of agents.jsonl and backlog.jsonl is first appended to `<home>/archive/<store>-YYYY-MM.jsonl`
 * (adapters/src/stores/fs/archive.ts), which the board never reads and `card status` does.
 *   agents.jsonl  runs that are over for good (ended more than `archiveDays` ago, on cards that are done or dropped by then, not failed or failed and
 *                 acked) go with their lines to the archive; every other run keeps its last beat, and a finished run that ended inside `keepDays`
 *                 keeps all its beats (state/src/records/agents/compact.ts)
 *   inbox.jsonl   the chapter reads, positions and build lines nothing writes any more go, whatever their age, and every consumer's cursor
 *                 moves with the file; the conversation stays (state/src/queues/requests/inbox-compact.ts)
 *   backlog.jsonl the stored cards of agents, sessions, PRs and stories that no run names and nobody can still be on (closed before the
 *                 cutoff, or an idle agent or session card with no PR and no story) go with their events to the archive, after agents.jsonl is
 *                 compacted so the runs it keeps are the ones that name a card; a card someone added goes too once it has been done or
 *                 dropped for `archive_done_days` (14), no open run names it, its branch is gone or merged and its story is approved or
 *                 landed (`backlog reopen` brings it back), else it stays whole (state/src/queues/backlog/backlog-compact.ts).
 * Before a file is swapped the folds of the old and the new lines are compared for every run and card that stays; a difference leaves
 * the file alone and says so. Nothing else rewrites a log, and a plain `doctor` only says when one is big.
 */
import { CARD_ARCHIVE_DAYS, DAY_MS, RUN_ARCHIVE_DAYS } from '@once-upon-a-diff/terms/retention';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { liveRegistry } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { checkoutFor } from '@once-upon-a-diff/foundation/repos';
import { megabytes } from './compact-lines.ts';
import {
  compactAgents,
  cardsNamedByRuns,
  compactBacklog,
  compactInbox,
  type Retention,
} from './compact-plans.ts';
import type { CompactRun } from './compact-one.ts';

export { cardsDiffer } from './compact-lines.ts';

/** A finished run that ended inside this many days keeps all its beats: none by default, a beat before the last is no reader's (the fold keeps the last). */
export const DEFAULT_KEEP_DAYS = 0;
/** Runs that ended longer ago than this (a week) go to the archive, on a card closed that long too. */
export const DEFAULT_ARCHIVE_DAYS = RUN_ARCHIVE_DAYS;

/**
 * A log this big gets a WARN from a plain doctor, naming `once-upon compact`. The limits sit above what a compacted log of this
 * size of work comes to (agents about 3.1 MB, inbox about 0.45 MB, backlog about 0.65 MB with 900 cards), so the warning means
 * compacting has not run for a while.
 */
export const BIG_LOG_BYTES: Record<string, number> = {
  'agents.jsonl': 3_500_000,
  'inbox.jsonl': 700_000,
  'backlog.jsonl': 1_000_000,
};

/** The sessions still running, whose cards stay; null when the registry cannot be trusted (every session card stays). */
export async function liveSessionIds(home: string): Promise<string[] | null> {
  const scan = await liveRegistry(readSettings(home).board.sessionsDir);
  const trusted = scan.health.folder === 'ok' && !scan.unknown;
  return trusted ? scan.sessions.map((one) => one.session) : null;
}

/** The logs over their size, as `name size` text. */
export function bigLogs(home: string): string[] {
  return Object.entries(BIG_LOG_BYTES).flatMap(([name, limit]) => {
    const file = path.join(home, name);
    const size = existsSync(file) ? statSync(file).size : 0;
    return size > limit ? [`${name} ${megabytes(size)}`] : [];
  });
}

export interface CompactOptions {
  /** a finished run that ended inside this many days keeps all its beats */
  keepDays?: number;
  /** runs that ended, on a card closed, longer ago than this go to the archive */
  archiveDays?: number;
  /** stored cards closed (or idle) longer than this go to the archive, with their claim rows: not before the board stops listing their story */
  cardArchiveDays?: number;
  now?: Date;
  /** the full ids of the sessions still running, whose cards stay; null when the registry could not be trusted (every session card stays) */
  liveSessions: string[] | null;
  dryRun?: boolean;
  /** a card someone added goes to the archive this many days after it is done or dropped (the `archive_done_days` setting, 14) */
  archiveDoneDays?: number;
  /** where a repo's checkout is, for asking whether a card's branch is gone or merged */
  checkoutOf?: (repo: string | null | undefined) => string | null;
}

function retentionOf(home: string, options: CompactOptions, nowMs: number): Retention {
  const {
    keepDays = DEFAULT_KEEP_DAYS,
    archiveDays = DEFAULT_ARCHIVE_DAYS,
    cardArchiveDays = CARD_ARCHIVE_DAYS,
    archiveDoneDays = readSettings(home).archiveDoneDays,
    checkoutOf = (repo) => checkoutFor(home, repo),
  } = options;
  return {
    foldCutoff: nowMs - keepDays * DAY_MS,
    cutoff: nowMs - archiveDays * DAY_MS,
    cardCutoff: nowMs - cardArchiveDays * DAY_MS,
    doneCutoff: nowMs - archiveDoneDays * DAY_MS,
    liveSessions: options.liveSessions,
    checkoutOf,
  };
}

/**
 * Compacts the logs; one line each for what changed (none when there was nothing to drop). With `dryRun` nothing is written and each
 * line says what would change.
 */
export function compactLogs(home: string, options: CompactOptions): string[] {
  const { now = new Date(), dryRun = false } = options;
  const run: CompactRun = { home, now, dryRun, report: [] };
  const retention = retentionOf(home, options, now.getTime());
  const keptAgents = compactAgents(run, retention);
  compactBacklog(run, retention, cardsNamedByRuns(home, keptAgents, dryRun));
  compactInbox(run);
  return run.report;
}

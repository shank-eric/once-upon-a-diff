// Before a swap the folds of the old and new lines are compared per run and card; a difference leaves the file alone and says so.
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

/** The limits sit above a compacted log's size (agents ~3.1 MB, inbox 0.45, backlog 0.65 with 900 cards): a warning means compacting lapsed. */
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

export function compactLogs(home: string, options: CompactOptions): string[] {
  const { now = new Date(), dryRun = false } = options;
  const run: CompactRun = { home, now, dryRun, report: [] };
  const retention = retentionOf(home, options, now.getTime());
  const keptAgents = compactAgents(run, retention);
  compactBacklog(run, retention, cardsNamedByRuns(home, keptAgents, dryRun));
  compactInbox(run);
  return run.report;
}

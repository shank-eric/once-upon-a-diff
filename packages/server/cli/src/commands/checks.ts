/*
 * `once-upon doctor`: is everything connected?
 */
import { doctor } from '@once-upon-a-diff/core/orchestration/bridge/doctor';
import {
  compactLogs,
  liveSessionIds,
} from '@once-upon-a-diff/core/orchestration/bridge/compact-logs';
import {
  storiesToCard,
  storyCardLines,
  undoStoryCards,
} from '@once-upon-a-diff/core/orchestration/bridge/story-card-migration';
import {
  prStoriesToCard,
  prStoryCardLines,
  undoPrStoryCards,
} from '@once-upon-a-diff/core/orchestration/bridge/pr-story-card-migration';
import { sweepHome } from '@once-upon-a-diff/core/orchestration/bridge/home-retention';
import { out } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';

/** The doctor flags that print or undo a migration (`--story-cards`, `--pr-story-cards` and their undos) instead of running the checks; false when none is given. */
function runMigrationFlag(home: string, opts: CliOpts): boolean {
  if (opts['undo-story-cards'] === true) {
    const { undone, kept } = undoStoryCards(home);
    out(
      `${undone.length} stories no longer name a card${kept.length ? `; ${kept.length} changed since and were left` : ''}`,
    );
  } else if (opts['story-cards'] === true) {
    const lines = storyCardLines(storiesToCard(home));
    out(lines.length ? lines.join('\n') : 'no local story without a card');
  } else if (opts['undo-pr-story-cards'] === true) {
    const { undone, kept } = undoPrStoryCards(home);
    out(
      `${undone.length} PR stories no longer name a card${kept.length ? `; ${kept.length} changed since and were left` : ''}`,
    );
  } else if (opts['pr-story-cards'] === true) {
    const lines = prStoryCardLines(prStoriesToCard(home));
    out(lines.length ? lines.join('\n') : 'no PR story without a card');
  } else {
    return false;
  }
  return true;
}

async function runDoctor(home: string, cfg: Config, opts: CliOpts) {
  if (runMigrationFlag(home, opts)) {
    return;
  }
  const days = opts['keep-days'];
  if (days !== undefined && !(Number(days) >= 0)) {
    throw new Error('--keep-days takes a number of days, 0 or more');
  }
  const ok = await doctor(home, cfg, {
    port: opts.port as string | undefined,
    wait: Number(opts.wait) || 0,
    fix: opts.fix === true,
    ...(opts['keep-days'] === undefined ? {} : { keepDays: Number(opts['keep-days']) }),
    out,
  });
  if (!ok) {
    process.exitCode = 1;
  }
}

/** A number of days (0 or more) from a flag, or undefined when it is not given. */
function daysFlag(opts: CliOpts, flag: string): number | undefined {
  const days = opts[flag];
  if (days === undefined) {
    return undefined;
  }
  if (!(Number(days) >= 0)) {
    throw new Error(`--${flag} takes a number of days, 0 or more`);
  }
  return Number(days);
}

async function runCompact(home: string, _cfg: Config, opts: CliOpts) {
  const keepDays = daysFlag(opts, 'keep-days');
  const archiveDays = daysFlag(opts, 'archive-days');
  const report = compactLogs(home, {
    ...(keepDays === undefined ? {} : { keepDays }),
    ...(archiveDays === undefined ? {} : { archiveDays }),
    dryRun: opts['dry-run'] === true,
    // a session still running keeps its card; with a registry that cannot be trusted, every session card stays
    liveSessions: await liveSessionIds(home),
  });
  report.push(...(await sweepHome(home, { dryRun: opts['dry-run'] === true })));
  out(
    report.length
      ? report.join('\n')
      : 'nothing in agents.jsonl, backlog.jsonl or inbox.jsonl to drop',
  );
}

export const checkCommands: Command[] = [
  {
    name: 'doctor',
    usage: [
      '  once-upon doctor  [--port N] [--wait S]                       is everything connected? a pass/fail list with fixes',
      '                    (--wait: give a bridge that was just started up to S seconds to answer)',
      "  once-upon doctor --fix [--keep-days N]                        compact the logs like `once-upon compact` (runs over N days old, 7, go) and fold a story's old reviewed.json and approved.json into review.json",
      '  once-upon doctor --story-cards                                print every link `doctor --fix` would make into a local story (with its step) and every story it leaves alone (with why); writes nothing',
      '  once-upon doctor --undo-story-cards                           take back the cards `doctor --fix` wrote into local stories (story-card.migration.json lists them)',
      '  once-upon doctor --pr-story-cards                             print every link `doctor --fix` would make into a PR story that is not merged (with its step) and every one it leaves alone (with why); writes nothing',
      '  once-upon doctor --undo-pr-story-cards                        take back the cards `doctor --fix` wrote into PR stories (pr-story-card.migration.json lists them)',
    ],
    run: runDoctor,
  },
  {
    name: 'compact',
    usage: [
      '  once-upon compact [--dry-run] [--keep-days N] [--archive-days N]  shrink agents.jsonl, backlog.jsonl and inbox.jsonl: runs over --archive-days (7) old on a done or dropped card,',
      '                    and the idle stored cards no run names, move to <home>/archive/<store>-YYYY-MM.jsonl (the board never reads it, `card status` does);',
      '                    a card someone added moves too once done or dropped for archive_done_days (14, config.json) with no open run, its branch gone or merged and its story approved or landed (`backlog reopen` brings a dropped one back);',
      '                    every run keeps its last beat (a finished run newer than --keep-days, 0, keeps all of them); the chapter reads, positions and build lines go;',
      '                    the latest old log is kept as <file>.<yyyymmdd>.bak. --dry-run writes nothing and prints what would change',
    ],
    run: runCompact,
  },
];

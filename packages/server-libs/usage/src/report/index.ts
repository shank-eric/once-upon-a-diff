/*
 * `once-upon usage report`: merges the stored coverage, route counts, UI action counts and the CLI command log into one
 * view per feature area. It works on partial data and says how much it has (the window, each source's last flush, a banner
 * under a week), takes a window (`since`), and says what changed since the last report from a small counts-only snapshot
 * (last-report.json). Reads the checkout's files to size them; writes only that snapshot.
 */
import { DAY_MS, WEEK_MS } from '@once-upon-a-diff/terms/retention';
import { readUsageJson, readUsageText } from '../adapters/usage-file.ts';
import { CLI_LOG } from '../cli-log.ts';
import { coverageFileOf } from '../capture.ts';
import type { ActionsFile } from '../counters.ts';
import { etDay } from '../days.ts';
import { asCoverage, type CoverageEntry, type CoverageFile } from '../merge.ts';
import { type FileUse, type Report } from './types.ts';
import { sourceFiles } from './files.ts';
import { commandCounts, fileUse, windowCounts } from './counts.ts';
import { areaRows } from './areas.ts';
import { compareWithBaseline } from './baseline.ts';

export const PARTIAL_UNDER_MS = WEEK_MS;

/** The windows' start as a day, from `--since YYYY-MM-DD` or `--last 24h|3d`. */
export function sinceDay(
  since: string | undefined,
  last: string | undefined,
  now: Date,
): string | null {
  if (since) {
    return /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : null;
  }
  const match = last ? /^(\d+)([hd])$/.exec(last) : null;
  if (!match) {
    return null;
  }
  const millis = Number(match[1]) * (match[2] === 'h' ? 3600000 : DAY_MS);
  return etDay(now.getTime() - millis);
}

/** Coverage growth by day: the current versions' uncovered counts, carried forward. */
function coverageGrowth(
  bridge: CoverageFile,
  cli: CoverageFile,
  inWindow: (day: string) => boolean,
): Report['growth'] {
  const days = new Set<string>();
  const perFile: { day: string; value: number; path: string }[] = [];
  for (const [rel, entries] of [...Object.entries(bridge.files), ...Object.entries(cli.files)]) {
    const entry: CoverageEntry | undefined = entries[0];
    for (const [day, value] of Object.entries(entry?.dayUncovered ?? {})) {
      days.add(day);
      perFile.push({ day, value, path: rel });
    }
  }
  return [...days]
    .sort()
    .filter(inWindow)
    .map((day) => {
      const latest = new Map<string, number>();
      for (const item of perFile
        .filter((one) => one.day <= day)
        .sort((left, right) => left.day.localeCompare(right.day))) {
        latest.set(item.path, Math.min(item.value, latest.get(item.path) ?? Infinity));
      }
      return { day, uncovered: [...latest.values()].reduce((sum, total) => sum + total, 0) };
    });
}

const stampsOf = (file: { since?: string; lastFlush?: string } | null) => ({
  since: file?.since ?? null,
  lastFlush: file?.lastFlush ?? null,
});

/** What each source (bridge, CLI, actions) says about when it started and last flushed. */
function sourcesOf(
  stored: { bridge: CoverageFile | null; cli: CoverageFile | null; actions: ActionsFile | null },
  bridgeStarts: number,
  now: Date,
): Report['sources'] {
  const bridgeFlush = stored.bridge?.lastFlush ?? null;
  return {
    bridge: {
      ...stampsOf(stored.bridge),
      starts: bridgeStarts,
      ageMs: bridgeFlush ? now.getTime() - new Date(bridgeFlush).getTime() : null,
    },
    cli: stampsOf(stored.cli),
    actions: stampsOf(stored.actions),
  };
}

const present = (values: (string | undefined)[]): string[] =>
  values.filter((value): value is string => !!value);

function spanOf(
  stored: { bridge: CoverageFile | null; cli: CoverageFile | null; actions: ActionsFile | null },
  stamp: string,
): { from: string; until: string } {
  const starts = present([stored.bridge?.since, stored.cli?.since, stored.actions?.since]);
  const ends = present([
    stored.bridge?.lastFlush,
    stored.cli?.lastFlush,
    stored.actions?.lastFlush,
  ]);
  return {
    from: starts.length ? starts.sort()[0] : stamp,
    until: ends.length ? ends.sort().at(-1)! : stamp,
  };
}

/** The report for a window, from the stored coverage, route and action counts and the CLI log; `save` moves the baseline. */
export function buildReport(input: {
  home: string;
  root: string;
  now?: Date;
  since?: string | null;
  save?: boolean;
}): Report {
  const now = input.now ?? new Date();
  const stamp = now.toISOString();
  const bridge = asCoverage(readUsageJson(input.home, coverageFileOf('bridge')), stamp);
  const cli = asCoverage(readUsageJson(input.home, coverageFileOf('cli')), stamp);
  const bridgeStored = readUsageJson<CoverageFile>(input.home, coverageFileOf('bridge'));
  const cliStored = readUsageJson<CoverageFile>(input.home, coverageFileOf('cli'));
  const actions = readUsageJson<ActionsFile>(input.home, 'actions.json');
  const sinceKey = input.since ?? null;
  const inWindow = (day: string) => !sinceKey || day >= sinceKey;

  const { routes, uiCounts, unmatched, unknownDropped } = windowCounts(actions, inWindow);
  const { commands, cliRuns } = commandCounts(readUsageText(input.home, CLI_LOG), inWindow);
  // files: the sources on disk, joined with the stored coverage
  const files = sourceFiles(input.root)
    .map((rel) => fileUse(input.root, rel, bridge, cli))
    .filter((file): file is FileUse => file !== null);

  const stored = { bridge: bridgeStored, cli: cliStored, actions };
  const { from, until } = spanOf(stored, stamp);

  const report: Report = {
    generatedAt: stamp,
    from,
    to: until,
    narrowed: !!sinceKey,
    partial: now.getTime() - new Date(from).getTime() < PARTIAL_UNDER_MS,
    sources: sourcesOf(stored, bridge.starts, now),
    cliRuns,
    areas: areaRows(files, routes, commands, uiCounts),
    files,
    routes,
    ui: uiCounts,
    commands,
    unmatched,
    unknownDropped,
    growth: coverageGrowth(bridge, cli, inWindow),
    since_last: null,
  };

  compareWithBaseline(report, {
    home: input.home,
    save: !!input.save,
    routes,
    uiCounts,
    commands,
    bridgeStarts: bridge.starts,
  });
  return report;
}

/*
 * `once-upon usage report`: merges the stored coverage, route counts, UI action counts and the CLI command log into one
 * view per feature area. It works on partial data and says how much it has (the window, each source's last flush, a banner
 * under a week), takes a window (`since`), and says what changed since the last report from a small counts-only snapshot
 * (last-report.json). Reads the checkout's files to size them; writes only that snapshot.
 */
import { DAY_MS, WEEK_MS } from '@once-upon-a-diff/terms/retention';
import { ACTIONS } from '@once-upon-a-diff/terms/usage-actions';
import { readUsageJson, readUsageText, writeUsageJson } from '../adapters/usage-file.ts';
import { COMMAND_AREAS, ROUTE_AREAS } from '../areas.ts';
import { CLI_LOG } from '../cli-log.ts';
import { coverageFileOf } from '../capture.ts';
import type { ActionsFile } from '../counters.ts';
import { etDay } from '../days.ts';
import { asCoverage, type CoverageEntry, type CoverageFile } from '../merge.ts';
import {
  type AreaUse,
  type Counts,
  type FileUse,
  type Report,
  type SinceLast,
  type Snapshot,
} from './types.ts';
import { sourceFiles } from './files.ts';
import { commandCounts, fileUse, isCommandLabel, isRouteZero, windowCounts } from './counts.ts';
import { areaRows } from './areas.ts';

export const PARTIAL_UNDER_MS = WEEK_MS;
const LAST_REPORT = 'last-report.json';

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

/** What each source (bridge, CLI, actions) says about when it started and last flushed. */
function sourcesOf(
  stored: { bridge: CoverageFile | null; cli: CoverageFile | null; actions: ActionsFile | null },
  bridgeStarts: number,
  now: Date,
): Report['sources'] {
  const bridgeFlush = stored.bridge?.lastFlush ?? null;
  return {
    bridge: {
      since: stored.bridge?.since ?? null,
      lastFlush: bridgeFlush,
      starts: bridgeStarts,
      ageMs: bridgeFlush ? now.getTime() - new Date(bridgeFlush).getTime() : null,
    },
    cli: { since: stored.cli?.since ?? null, lastFlush: stored.cli?.lastFlush ?? null },
    actions: { since: stored.actions?.since ?? null, lastFlush: stored.actions?.lastFlush ?? null },
  };
}

/** Every counted thing under its kind (`route x`, `action x`, `command x`), for the snapshot's movers. */
function snapshotCounts(routes: Counts, uiCounts: Counts, commands: Counts): Counts {
  const counts: Counts = {};
  for (const [kind, table] of [
    ['route', routes],
    ['action', uiCounts],
    ['command', commands],
  ] as const) {
    for (const [key, total] of Object.entries(table)) {
      counts[`${kind} ${key}`] = total;
    }
  }
  return counts;
}

/** The routes, actions and commands nothing used, each under its kind, for the snapshot's first hits. */
function zeroUses(routes: Counts, uiCounts: Counts, commands: Counts): string[] {
  return [
    ...Object.keys(ROUTE_AREAS)
      .filter((key) => isRouteZero(key, routes))
      .map((key) => `route ${key}`),
    ...Object.keys(ACTIONS)
      .filter((key) => !uiCounts[key])
      .map((key) => `action ${key}`),
    ...Object.keys(COMMAND_AREAS)
      .filter(
        (name) =>
          name !== 'usage' && !Object.keys(commands).some((label) => isCommandLabel(label, name)),
      )
      .map((name) => `command ${name}`),
  ];
}

/** What changed since the last report's snapshot. */
function sinceLastReport(
  last: Snapshot,
  areas: AreaUse[],
  counts: Counts,
  zero: string[],
  bridgeStarts: number,
): SinceLast {
  const zeroBefore = new Set(last.zero ?? []);
  return {
    at: last.at,
    newlyCoveredLines: Object.fromEntries(
      areas
        .map(
          (row) =>
            [
              row.area,
              (last.uncoveredByArea?.[row.area] ?? row.uncoveredLines) - row.uncoveredLines,
            ] as const,
        )
        .filter(([, delta]) => delta > 0),
    ),
    firstHits: [...zeroBefore].filter((item) => !zero.includes(item)),
    movers: Object.entries(counts)
      .map(([name, total]) => ({ name, delta: total - (last.counts?.[name] ?? 0) }))
      .filter((item) => item.delta > 0)
      .sort((left, right) => right.delta - left.delta)
      .slice(0, 8),
    newRestarts: Math.max(0, bridgeStarts - (last.starts ?? 0)),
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
  const starts = [bridgeStored?.since, cliStored?.since, actions?.since].filter(
    (value): value is string => !!value,
  );
  const ends = [bridgeStored?.lastFlush, cliStored?.lastFlush, actions?.lastFlush].filter(
    (value): value is string => !!value,
  );
  const from = starts.length ? starts.sort()[0] : stamp;
  const until = ends.length ? ends.sort().at(-1)! : stamp;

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

  // what changed since the last report
  const last = readUsageJson<Snapshot>(input.home, LAST_REPORT);
  const counts = snapshotCounts(routes, uiCounts, commands);
  const zero = zeroUses(routes, uiCounts, commands);
  if (last && typeof last.at === 'string') {
    report.since_last = sinceLastReport(last, report.areas, counts, zero, bridge.starts);
  }
  // only a full report moves the baseline: windowed counts saved as it would make the next full one all "movers"
  if (input.save && !sinceKey) {
    writeUsageJson(input.home, LAST_REPORT, {
      at: stamp,
      uncoveredByArea: Object.fromEntries(
        report.areas.map((row) => [row.area, row.uncoveredLines]),
      ),
      counts,
      zero,
      starts: bridge.starts,
    } satisfies Snapshot);
  }
  return report;
}

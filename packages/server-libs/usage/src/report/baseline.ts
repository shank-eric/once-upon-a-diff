import { ACTIONS } from '@once-upon-a-diff/terms/usage-actions';
import { readUsageJson, writeUsageJson } from '../adapters/usage-file.ts';
import { COMMAND_AREAS, ROUTE_AREAS } from '../areas.ts';
import { isCommandLabel, isRouteZero } from './counts.ts';
import type { AreaUse, Counts, Report, SinceLast, Snapshot } from './types.ts';

const LAST_REPORT = 'last-report.json';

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
  {
    areas,
    counts,
    zero,
    bridgeStarts,
  }: { areas: AreaUse[]; counts: Counts; zero: string[]; bridgeStarts: number },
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

export function compareWithBaseline(
  report: Report,
  {
    home,
    save,
    routes,
    uiCounts,
    commands,
    bridgeStarts,
  }: {
    home: string;
    save: boolean;
    routes: Counts;
    uiCounts: Counts;
    commands: Counts;
    bridgeStarts: number;
  },
): void {
  const last = readUsageJson<Snapshot>(home, LAST_REPORT);
  const counts = snapshotCounts(routes, uiCounts, commands);
  const zero = zeroUses(routes, uiCounts, commands);
  if (last && typeof last.at === 'string') {
    report.since_last = sinceLastReport(last, { areas: report.areas, counts, zero, bridgeStarts });
  }
  // only a full report moves the baseline: windowed counts saved as it would make the next full one all "movers"
  if (save && !report.narrowed) {
    writeUsageJson(home, LAST_REPORT, {
      at: report.generatedAt,
      uncoveredByArea: Object.fromEntries(
        report.areas.map((row) => [row.area, row.uncoveredLines]),
      ),
      counts,
      zero,
      starts: bridgeStarts,
    } satisfies Snapshot);
  }
}

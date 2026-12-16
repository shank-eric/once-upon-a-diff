import { readFileSync } from 'node:fs';
import path from 'node:path';
import { POLLED_ROUTES, UNCOUNTED_ROUTES, areaOfPath } from '../areas.ts';
import type { ActionsFile } from '../counters.ts';
import { andBits, countBits, fromBase64, nonBlankLines, shaOf } from '../lines.ts';
import { type CoverageEntry, type CoverageFile } from '../merge.ts';
import { type Counts, type FileUse } from './types.ts';

type SurfaceTables = Record<string, Record<string, number>> | undefined;

function addRouteTables(tables: SurfaceTables, into: Counts): number {
  let unmatched = 0;
  for (const table of Object.values(tables ?? {})) {
    for (const [key, total] of Object.entries(table)) {
      if (key === 'unmatched') {
        unmatched += total;
      } else {
        into[key] = (into[key] ?? 0) + total;
      }
    }
  }
  return unmatched;
}

function addActionTables(tables: SurfaceTables, into: Counts): void {
  for (const table of Object.values(tables ?? {})) {
    for (const [key, total] of Object.entries(table)) {
      into[key] = (into[key] ?? 0) + total;
    }
  }
}

/** The route, UI action and unmatched counts of the days in the window. */
export function windowCounts(
  actions: ActionsFile | null,
  inWindow: (day: string) => boolean,
): { routes: Counts; uiCounts: Counts; unmatched: number; unknownDropped: number } {
  const routes: Counts = {};
  const uiCounts: Counts = {};
  let unmatched = 0;
  let unknownDropped = 0;
  for (const [day, counts] of Object.entries(actions?.days ?? {})) {
    if (!inWindow(day)) {
      continue;
    }
    unmatched += addRouteTables(counts.routes, routes);
    addActionTables(counts.ui, uiCounts);
    unknownDropped += counts.unknownDropped ?? 0;
  }
  return { routes, uiCounts, unmatched, unknownDropped };
}

/** The CLI log's runs per command label in the window, and how many runs there were. */
export function commandCounts(
  log: string,
  inWindow: (day: string) => boolean,
): { commands: Counts; cliRuns: number } {
  const commands: Counts = {};
  let cliRuns = 0;
  for (const line of log.split('\n')) {
    const [day, label] = line.split(' ');
    if (day && label && inWindow(day)) {
      commands[label] = (commands[label] ?? 0) + 1;
      cliRuns++;
    }
  }
  return { commands, cliRuns };
}

/** Whether a logged command label is the command or one of its subcommands (`backlog.add` is a `backlog`). */
export const isCommandLabel = (label: string, name: string) =>
  label === name || label.startsWith(`${name}.`);

/** Whether a route is one a person's use of the feature would hit, and nothing hit it: a poll or an uncounted route says nothing. */
export const isRouteZero = (key: string, routes: Counts) =>
  !routes[key] && !POLLED_ROUTES.has(key) && !UNCOUNTED_ROUTES.has(key);

function mergedCoverage(pool: CoverageEntry[]): { bits: Uint8Array | null; mode: FileUse['mode'] } {
  let bits: Uint8Array | null = null;
  let mode: FileUse['mode'] = null;
  for (const entry of pool) {
    bits = bits ? andBits(bits, fromBase64(entry.uncovered)) : fromBase64(entry.uncovered);
    mode = mode === 'function' || entry.mode === 'function' ? 'function' : 'lines';
  }
  return { bits, mode };
}

/** One source file joined with the stored coverage of its versions, or null when it cannot be read. */
export function fileUse(
  root: string,
  rel: string,
  bridge: CoverageFile,
  cli: CoverageFile,
): FileUse | null {
  let text = '';
  try {
    text = readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return null;
  }
  const sha = shaOf(text);
  const versions = [...(bridge.files[rel] ?? []), ...(cli.files[rel] ?? [])];
  const exact = versions.filter((entry) => entry.sha === sha);
  const pool = exact.length ? exact : versions.slice(0, 1);
  const { bits, mode } = mergedCoverage(pool);
  return {
    path: rel,
    area: areaOfPath(rel),
    codeLines: nonBlankLines(text),
    uncovered: bits ? countBits(bits) : null,
    stale: !exact.length && versions.length > 0,
    mode,
  };
}

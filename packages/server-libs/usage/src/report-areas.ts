import { ACTIONS, AREAS } from '@once-upon-a-diff/terms/usage-actions';
import { COMMAND_AREAS, POLLED_ROUTES, ROUTE_AREAS, type AreaOrNone } from './areas.ts';
import { type AreaUse, type Counts, type FileUse } from './report-types.ts';
import { inNodeScope } from './report-files.ts';
import { isCommandLabel, isRouteZero } from './report-counts.ts';

/** A feature area with nothing counted yet. */
const emptyAreaUse = (area: AreaOrNone): AreaUse => ({
  area,
  files: 0,
  codeLines: 0,
  uncoveredLines: 0,
  neverLoaded: [],
  routesTotal: 0,
  routeCalls: 0,
  routesZero: [],
  commandsTotal: 0,
  commandRuns: 0,
  commandsZero: [],
  actionsTotal: 0,
  actionCounts: 0,
  actionsZero: [],
});

/** Adds the files the bridge can load to their areas: lines, and the files never loaded. */
function addFiles(areaOf: (name: AreaOrNone) => AreaUse, files: FileUse[]): void {
  for (const file of files.filter((one) => inNodeScope(one.path))) {
    const row = areaOf(file.area);
    row.files++;
    row.codeLines += file.codeLines;
    if (file.uncovered === null) {
      row.neverLoaded.push(file.path);
      row.uncoveredLines += file.codeLines;
    } else {
      row.uncoveredLines += file.uncovered;
    }
  }
}

/** Adds each route to its area: how many there are, their calls (a poll's are not use) and the ones nothing hit. */
function addRoutes(areaOf: (name: AreaOrNone) => AreaUse, routes: Counts): void {
  for (const [key, area] of Object.entries(ROUTE_AREAS)) {
    const row = areaOf(area);
    row.routesTotal++;
    row.routeCalls += POLLED_ROUTES.has(key) ? 0 : (routes[key] ?? 0);
    if (isRouteZero(key, routes)) {
      row.routesZero.push(key);
    }
  }
}

/** Adds each command to its area: how many there are, their runs and the ones never run. */
function addCommands(areaOf: (name: AreaOrNone) => AreaUse, commands: Counts): void {
  for (const [name, area] of Object.entries(COMMAND_AREAS)) {
    const row = areaOf(area);
    row.commandsTotal++;
    const runs = Object.entries(commands)
      .filter(([label]) => isCommandLabel(label, name))
      .reduce((sum, [, total]) => sum + total, 0);
    row.commandRuns += runs;
    // `usage` is never logged (a report must not count itself), so its zero says nothing
    if (!runs && name !== 'usage') {
      row.commandsZero.push(name);
    }
  }
}

/** Adds each UI action to its area: how many there are, their counts and the ones never taken. */
function addActions(areaOf: (name: AreaOrNone) => AreaUse, uiCounts: Counts): void {
  for (const [name, { area }] of Object.entries(ACTIONS)) {
    const row = areaOf(area);
    row.actionsTotal++;
    row.actionCounts += uiCounts[name] ?? 0;
    if (!uiCounts[name]) {
      row.actionsZero.push(name);
    }
  }
}

/** The per-area rows, every area present even when nothing was counted for it. */
export function areaRows(
  files: FileUse[],
  routes: Counts,
  commands: Counts,
  uiCounts: Counts,
): AreaUse[] {
  const areas = new Map<string, AreaUse>();
  const areaOf = (name: AreaOrNone): AreaUse => {
    let row = areas.get(name);
    if (!row) {
      row = emptyAreaUse(name);
      areas.set(name, row);
    }
    return row;
  };
  for (const name of AREAS) {
    areaOf(name);
  }
  addFiles(areaOf, files);
  addRoutes(areaOf, routes);
  addCommands(areaOf, commands);
  addActions(areaOf, uiCounts);
  return [...areas.values()];
}

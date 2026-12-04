#!/usr/bin/env node
// Summarizes the `board build` lines in bridge.log: build ms and the event loop's longest stall per build (median, p90, p99),
// and per stage the summed wall ms and, on lines that carry it, loop-busy ms (the loop ran any code during the stage, the bridge's other work included: an upper bound on what the stage itself blocks). Read-only.
// A stage named `name_w` ran in the board's worker thread: its busy is that thread's own loop, not the bridge's (each thread measures its own), so only the plain names say what blocks the bridge.
// Usage: node scripts/board-loop-stats.mjs [bridge.log] [--since ISO]
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

const args = process.argv.slice(2);
const sinceAt = args.indexOf('--since');
const since = sinceAt >= 0 ? args.splice(sinceAt, 2)[1] : '';
const home = process.env.ONCE_UPON_HOME ?? path.join(homedir(), '.once-upon');
const file = args[0] ?? path.join(home, 'bridge.log');

const percentile = (values, rank) => {
  if (!values.length) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.ceil((rank / 100) * sorted.length) - 1)];
};
// only the stamped copy: the bridge also writes each line unstamped to stderr, which lands in the same file
const buildLine =
  /^(\d{4}-\d\d-\d\dT[\d:.]+Z) board build (\d+) ms \((.*?)\); event loop max (\d+) ms, p99 (\d+) ms(?:, p90 (\d+) ms)?/;
const NO_STAGE = /^no stage over/;
const builds = [];
const stages = new Map();

function addStages(list) {
  if (NO_STAGE.test(list)) {
    return;
  }
  for (const stage of list.matchAll(/(\w+) (\d+)(?: \((\d+) (?:busy|blocked)\))?/g)) {
    const row = stages.get(stage[1]) ?? { wall: 0, blocked: 0, count: 0, withBlocked: 0 };
    row.wall += Number(stage[2]);
    row.count += 1;
    if (stage[3] !== undefined) {
      row.blocked += Number(stage[3]);
      row.withBlocked += 1;
    }
    stages.set(stage[1], row);
  }
}

for (const text of readFileSync(file, 'utf8').split('\n')) {
  const found = text.match(buildLine);
  if (!found || (since && found[1] < since)) {
    continue;
  }
  builds.push({
    took: Number(found[2]),
    stall: Number(found[4]),
    p90: found[6] === undefined ? null : Number(found[6]),
  });
  addStages(found[3]);
}
const tooks = builds.map((build) => build.took);
const stalls = builds.map((build) => build.stall);
const p90s = builds.map((build) => build.p90).filter((value) => value !== null);
const summary = (values) =>
  `median ${percentile(values, 50)}, p90 ${percentile(values, 90)}, p99 ${percentile(values, 99)}, worst ${percentile(values, 100)}`;
console.log(`builds ${builds.length}${since ? ` since ${since}` : ''}`);
console.log(`build ms: ${summary(tooks)}`);
console.log(`loop stall (longest per build) ms: ${summary(stalls)}`);
if (p90s.length) {
  console.log(
    `loop stall p90 within a build window, ms (${p90s.length} builds): median ${percentile(p90s, 50)}, p90 ${percentile(p90s, 90)}`,
  );
}
console.log('stage: summed wall s | summed loop-busy s (builds that logged it) | builds naming it');
for (const [name, row] of [...stages].sort((left, right) => right[1].wall - left[1].wall)) {
  const blocked = row.withBlocked
    ? `${(row.blocked / 1000).toFixed(1)} (${row.withBlocked})`
    : 'n/a';
  console.log(`  ${name}: ${(row.wall / 1000).toFixed(1)} | ${blocked} | ${row.count}`);
}

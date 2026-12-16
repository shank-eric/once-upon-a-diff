import os from 'node:os';
import type { StageTimes } from './stages/clock.ts';
import type { applyKicks } from './facts.ts';
import type { BoardOptions } from './options.ts';
import { takeLoopDelay } from './loop-delay.ts';

/** The stage times of every pass of a build added up by stage, in the order the stages first ran. */
export function sumStages(times: StageTimes): StageTimes {
  const sums = new Map<string, [number, number]>();
  for (const [stage, spent, busy] of times) {
    const sum = sums.get(stage) ?? [0, 0];
    sums.set(stage, [sum[0] + spent, sum[1] + busy]);
  }
  return [...sums].map(([stage, [spent, busy]]) => [stage, spent, busy]);
}

/** The kicks' total main-thread time and the slowest one, only over the 10 ms floor like the build line's stages, and any kick that threw. */
export function logKicks(
  log: BoardOptions['log'],
  { started, busyMs, slowest, errors }: Awaited<ReturnType<typeof applyKicks>>,
): void {
  if (busyMs >= 10) {
    const slow = slowest ? `, slowest ${slowest.name} ${Math.round(slowest.ms)} ms` : '';
    log?.(`board kicks: applyKicks ${Math.round(busyMs)} ms busy, ${started} started${slow}`);
  }
  for (const error of errors) {
    log?.(`board kick failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** One line per build: where the time went (wall ms, and the part the event loop was busy, "busy": all code on the loop during the stage, other bridge work included, so an upper bound on what the stage blocks; the rest waited on git, gh or timers; a stage that ran in the worker has a `_w` suffix and its busy is the worker's own loop, not the bridge's) and the loop's stall since the last build (other requests waiting). */
export function logBuild(
  log: BoardOptions['log'],
  took: number,
  times: StageTimes,
  passes: number,
): void {
  const loop = takeLoopDelay();
  if (!log) {
    return;
  }
  const stages = times
    .filter(([, spent]) => spent >= 10)
    .map(([stage, spent, blocked]) => `${stage} ${spent} (${blocked} busy)`)
    .join(', ');
  log(
    `board build ${Math.round(took)} ms (${stages || 'no stage over 10 ms'}); event loop max ${loop.max} ms, p99 ${loop.p99} ms, p90 ${loop.p90} ms since the last build; load ${os.loadavg()[0].toFixed(2)}; ${passes} ${passes === 1 ? 'pass' : 'passes'}`,
  );
}

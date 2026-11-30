import { performance } from 'node:perf_hooks';

/** How long each stage of one build took, in order, for the build log line (Board.build): wall ms, and how much of it the event loop was busy (any code on the loop, the bridge's other work included, so an upper bound on what the stage itself blocks); the rest was waiting on git, gh or timers. */
export type StageTimes = [stage: string, ms: number, busyMs: number][];

/** Marks the end of each stage of a build: `mark('readLive')` records the time since the last mark. */
export class StageClock {
  readonly times: StageTimes = [];
  private last = performance.now();
  private lastLoop = performance.eventLoopUtilization();

  mark(stage: string): void {
    const now = performance.now();
    const loop = performance.eventLoopUtilization();
    // active time since the last mark: the loop was running code (the build's sync reads, or other work, which is why this is an upper bound), not idle in its poll
    const busy = performance.eventLoopUtilization(loop, this.lastLoop).active;
    this.times.push([
      stage,
      Math.round(now - this.last),
      Math.min(Math.round(busy), Math.round(now - this.last)),
    ]);
    this.last = now;
    this.lastLoop = loop;
  }
}

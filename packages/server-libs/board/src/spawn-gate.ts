import type { Runner } from '@once-upon-a-diff/adapters/os';

/** How many of the board's quick git children may run at once. */
export const SPAWN_CAP = 6;

/** How many slow children (the network `ls-remote` of an ahead look, the scan's `du` walk, the review watcher's `gh` asks) may run at once, on a gate of their own. */
export const SLOW_CAP = 2;

/**
 * Starts the bridge's git and gh calls (the looks, the worktree scan, the review watcher's forks) a few at a time, each on its own turn of the event loop.
 * `child_process` forks on the loop, so 40 looks started in one tick block it for 100 ms or more; queued here they start
 * one per macrotask. A call's own timeout starts when it does, so time in the queue never counts against it. The gate
 * wraps one call and never a callee that is gated too, so it cannot wait on itself. Only quick local calls take a slot
 * here: a call that can run for many seconds (the network, a disk walk) goes through a gate of its own (SLOW_CAP), so it can
 * never hold up the quick looks a build waits on.
 */
export class SpawnGate {
  private waiting: (() => void)[] = [];

  private running = 0;

  private scheduled = false;

  private readonly cap: number;

  constructor(cap = SPAWN_CAP) {
    this.cap = cap;
  }

  /** Runs `start` when fewer than the cap are running, on a fresh turn of the loop. */
  run<T>(start: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push(() => {
        (async () => start())()
          .then(resolve, reject)
          .finally(() => this.finish());
      });
      this.pump();
    });
  }

  private finish(): void {
    this.running--;
    this.pump();
  }

  private pump(): void {
    if (this.scheduled || this.running >= this.cap || !this.waiting.length) {
      return;
    }
    this.scheduled = true;
    // one start per turn: the next waits for the loop to come round again
    setImmediate(() => {
      this.scheduled = false;
      const begin = this.waiting.shift();
      if (begin && this.running < this.cap) {
        this.running++;
        begin();
      } else if (begin) {
        this.waiting.unshift(begin);
      }
      this.pump();
    });
  }
}

/** `run` with every call started through `gate`, except `du` (a disk walk of many seconds), which starts through `slowGate`. */
export function gatedRunner(gate: SpawnGate, slowGate: SpawnGate, run: Runner): Runner {
  return (cmd, args, timeoutMs) =>
    (cmd === 'du' ? slowGate : gate).run(() => run(cmd, args, timeoutMs));
}

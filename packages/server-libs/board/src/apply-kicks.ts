import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxStory } from '@once-upon-a-diff/contracts/types';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { PrWatcher } from './stages/pr-watcher.ts';
import type { AheadLooks } from './ahead-looks.ts';
import type { MoveLooks } from './move-looks.ts';
import type { WorktreeScanner } from './worktrees/worktrees.ts';

/** A read that would also have started something on the main thread, written down to be done after the build. */
export type Kick =
  | { on: 'review'; call: 'kick'; args: [InboxStory[], number] }
  | { on: 'review'; call: 'kickInfo'; args: [string, number, number] }
  | { on: 'review'; call: 'kickBranch'; args: [string, string, string, number, string[]?] }
  | { on: 'review'; call: 'kickLocal'; args: [LocalEntry[], number] }
  | { on: 'review'; call: 'kickRequested'; args: [number] }
  | { on: 'looks'; call: 'tipOf'; args: [string, string] }
  | { on: 'looks'; call: 'aheadFor'; args: Parameters<AheadLooks['aheadFor']> }
  | { on: 'looks'; call: 'movedPast'; args: Parameters<MoveLooks['movedPast']> }
  | { on: 'looks'; call: 'branchOf'; args: [string, number] }
  | { on: 'looks'; call: 'repoOf'; args: [string] }
  | { on: 'looks'; call: 'worktreesOf'; args: [string, number] }
  | { on: 'looks'; call: 'mergedLocally'; args: [Worktree[], string, number] }
  | { on: 'scanner'; call: 'kick'; args: [string[]] };

/** The lookups a kick may name, each callable with the kick's args. */
type LookCalls = Record<Extract<Kick, { on: 'looks' }>['call'], (...args: never[]) => unknown>;

/** How long kicks start in one go before the rest wait for the next turn of the loop. */
const KICK_SLICE_MS = 10;

/** The most kicks one slice starts, whatever the clock says: a load that slows the clock must not let one slice run many. */
const KICK_SLICE_MAX = 5;

/** What `applyKicks` starts kicks on, and `closed` (the board closing) that stops the drain before its next kick. */
export type KickTargets = {
  review: PrWatcher;
  looks: { track(look: Promise<unknown>): void; lookups: LookCalls };
  scanner: Pick<WorktreeScanner, 'kick'>;
  closed?: () => boolean;
};

/** The kick whose start took longest: its `on.call` name and the ms its start call held the loop. */
export type SlowestKick = { name: string; ms: number };

/** What a drain did: kicks started, the main-thread time they took across all slices, the slowest kick, and the errors kicks threw. */
export type KickDrain = {
  started: number;
  busyMs: number;
  slowest: SlowestKick | null;
  errors: unknown[];
};

/**
 * Starts on the main thread what the build's reads would have started, in the order they were made. A kick forks a git or
 * gh child (`child_process` forks on the loop, 100 ms or more each under load), so starting dozens in one tick held the
 * whole bridge: after `KICK_SLICE_MS` of starting (or `KICK_SLICE_MAX` kicks), the rest wait for the loop's next turn. The caller does not wait for
 * the returned drain (it tracks it); a few quick kicks all start before it returns. A kick that throws is recorded in
 * the result and the rest still start; a closed board starts no more.
 */
export async function applyKicks(kicks: Kick[], targets: KickTargets): Promise<KickDrain> {
  const { closed } = targets;
  const drain: KickDrain = { started: 0, busyMs: 0, slowest: null, errors: [] };
  const seen = new Set<string>();
  let sliceStart = performance.now();
  let sliceKicks = 0;
  for (const kick of kicks) {
    if (sliceKicks >= KICK_SLICE_MAX || performance.now() - sliceStart >= KICK_SLICE_MS) {
      drain.busyMs += performance.now() - sliceStart;
      await new Promise<void>((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
      sliceKicks = 0;
    }
    if (closed?.()) {
      break;
    }
    // a look, scan or review ask made twice in one build is one (a review kick of one build carries the build's one `now`)
    const key = `${kick.on}\0${kick.call}\0${JSON.stringify(kick.args)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    sliceKicks += 1;
    const kickStart = performance.now();
    try {
      startKick(kick, targets);
      drain.started += 1;
    } catch (error) {
      drain.errors.push(error);
    }
    noteSlowest(drain, kick, performance.now() - kickStart);
  }
  drain.busyMs += performance.now() - sliceStart;
  return drain;
}

/** Keeps the kick whose start held the loop longest. */
function noteSlowest(drain: KickDrain, kick: Kick, took: number): void {
  if (!drain.slowest || took > drain.slowest.ms) {
    drain.slowest = { name: `${kick.on}.${kick.call}`, ms: took };
  }
}

function startKick(kick: Kick, { review, looks, scanner }: KickTargets): void {
  if (kick.on === 'review') {
    (review[kick.call] as (...args: unknown[]) => void)(...kick.args);
  } else if (kick.on === 'scanner') {
    scanner.kick(...kick.args);
  } else {
    // tracked, so `idle()` waits for the look (the repo's lookup waits on a timer and a git child before its own tracking)
    looks.track(
      Promise.resolve(
        (looks.lookups[kick.call] as (...args: unknown[]) => unknown)(...kick.args),
      ).catch(() => undefined),
    );
  }
}

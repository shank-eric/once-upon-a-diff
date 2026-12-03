/*
 * The heavy-run lock: heavy commands (a full test suite, a browser run, a whole-repo typecheck or lint, deploy gates) take
 * turns machine-wide, whichever repo or agent runs them, so parallel ones don't use up the memory.
 *
 * The lock is a folder, `$ONCE_UPON_HEAVY_LOCK` or `${XDG_CACHE_HOME:-~/.cache}/heavy-run.lock`, made and kept fresh by the
 * proper-lockfile package (mkdir, so only one process can make it; the holder touches it every half of the stale age while it
 * runs, and the package removes it when the process exits). A lock nobody has touched for `$ONCE_UPON_HEAVY_STALE_MS`
 * (default a minute, at least two seconds) was left by a crash (SIGKILL) and is taken over by the next waiter: a killed
 * holder blocks the others for up to that long. The holder's name goes in `<lock>.who` beside the folder (`<name> (3:40 PM):
 * <command>`, then `pid <its pid>` on a second line), because the package's folder must stay empty; a waiter says who it waits for, once, and polls every
 * `$ONCE_UPON_HEAVY_POLL` seconds (default 5). A `.who` older than the lock folder is a crashed holder's and is not believed. A lock folder over the stale age whose
 * holder's pid still runs (it stalled, for instance across the Mac's sleep) is waited for, not taken over; a dead or missing pid keeps the stale rule.
 *
 * A run waiting for the lock keeps `<lock>-waiters/<name>.<its pid>` (removed when it has the lock; the folder goes when empty, a dead pid's file is ignored and cleared by `heavyHolders`), so a run queued behind another is still known to be at work.
 *
 * A deploy (`runHeavy` with `priority: 'deploy'`, which only `once-upon deploy` passes) goes ahead of the other waiters: its waiter file holds the text `deploy`, and
 * a waiting run that is not a deploy takes no turn while a live deploy waiter other than itself is there (it says "waiting for a deploy"). The holder is never
 * preempted, and a deploy record older than two hours is ignored, so a reused pid or a hung deploy cannot starve the others. The record is written after a deploy's first failed attempt,
 * so authors that poll in that first interval can still win once. A run that waited says so when it gets the lock, `once-upon heavy: waited 312 s (position 3 on arrival,
 * behind <holder>)`: the position counts the waiters ahead of it plus itself, the holder not counted, as of its arrival (the order of arrival, not a promised order of turns: waiters that are not deploys still race for the folder).
 *
 * A lane is a second lock of the same kind, its own queue with at most one holder at a time, so a single-spec browser run need
 * not wait behind the main lock: `browser` is the one lane, at `$ONCE_UPON_HEAVY_LOCK_BROWSER`, else `<$ONCE_UPON_HEAVY_LOCK>-browser`
 * when that is set, else `${XDG_CACHE_HOME:-~/.cache}/heavy-run-browser.lock`. Nothing checks memory: the most that runs at once is one
 * main-lock holder and one browser-lane run.
 *
 * A file or link at the lock path is cleared away once it is over two seconds old.
 *
 * The command runs in the caller's folder with its stdio. `$ONCE_UPON_PATH`, when set and not empty, is the PATH the command
 * gets (and is not passed on): a caller that must run once-upon under `fnm exec --using=24` passes its own PATH this way, so
 * the command runs under the Node the caller's shell picked, not under Node 24. A signal to this process goes on to the
 * command, and the lock is freed when the command ends. With a `logFile` the command's stdout and stderr go to that file instead
 * (made owner-only, with its folder, before the wait), and so do the lines `say` would have printed (the wait, a command that can't start): nothing reaches the caller's terminal, which is how `once-upon deploy` keeps a deploy to one line. The command also gets the umask the caller had (`ONCE_UPON_CALLER_UMASK`,
 * which bin/once-upon.ts records before it sets its own 0077), so what it creates keeps the modes it would have had without us.
 */
export { HEAVY_LANES, type HeavyLane } from './paths.ts';
export { heavyHolders } from './queue.ts';
export type { Waited } from './take.ts';
export { runHeavy, type HeavyOptions } from './run.ts';
export { withHeavyLock } from './with-lock.ts';

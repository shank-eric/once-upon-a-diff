/* a fixed sleep fails under the deploy gate's load */
import { performance } from 'node:perf_hooks';
import type { TestContext } from 'node:test';
// node's own timer: a test file may replace the global one
import { setTimeout as sleep } from 'node:timers/promises';

const POLL_MS = 10;
const DEFAULT_TIMEOUT_MS = 30_000;

export type WaitOptions = { timeoutMs?: number; label?: string };

/** Poll `check` until it returns something truthy; resolves with that value. */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  { timeoutMs = DEFAULT_TIMEOUT_MS, label = 'the condition' }: WaitOptions = {},
): Promise<NonNullable<T>> {
  // performance.now, not Date: fakeClock freezes Date, and the deadline must still come
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const got = await check();
    if (got) {
      return got as NonNullable<T>;
    }
    if (performance.now() >= deadline) {
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    }
    await sleep(POLL_MS);
  }
}

/** Poll the text `read` returns until a line matches `pattern`; resolves with that line. */
export function waitForLine(
  read: () => string,
  pattern: RegExp | string,
  { timeoutMs, label }: WaitOptions = {},
): Promise<string> {
  const matches = (line: string) =>
    typeof pattern === 'string' ? line.includes(pattern) : pattern.test(line);
  return waitFor(() => read().split('\n').find(matches), {
    timeoutMs,
    label: label ?? `a line matching ${pattern}`,
  });
}

export function fakeClock(ctx: TestContext, start = 0) {
  ctx.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: start });
  return {
    now: () => Date.now(),
    tick: (millis: number) => ctx.mock.timers.tick(millis),
    restore: () => ctx.mock.timers.reset(),
  };
}

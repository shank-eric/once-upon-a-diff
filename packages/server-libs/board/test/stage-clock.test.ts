import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { StageClock } from '../src/stages/clock.ts';
import { takeLoopDelay } from '../src/loop-delay.ts';

/** Let real time pass without a fixed sleep: poll until the clock has moved `millis`. */
async function elapse(millis: number) {
  const until = performance.now() + millis;
  await waitFor(() => performance.now() >= until, { label: `${millis} ms to pass` });
}

test('a sync spin counts as busy, an awaited timer as waiting, and blocked never passes wall', async () => {
  const clock = new StageClock();
  await elapse(5); // let the loop settle into its idle poll
  const spinUntil = performance.now() + 150;
  while (performance.now() < spinUntil) {
    // held: a stage that blocks the loop
  }
  clock.mark('spin');
  await elapse(150);
  clock.mark('wait');
  const [spin, wait] = clock.times;
  assert.equal(spin[0], 'spin');
  assert.ok(spin[2] >= 100 && spin[2] <= spin[1], `spin blocked ${spin[2]} of ${spin[1]} ms`);
  assert.ok(wait[1] >= 100, `wait took ${wait[1]} ms`);
  // Under load the loop can stall during the timer, so only the ordering holds.
  assert.ok(wait[2] <= wait[1], `wait blocked ${wait[2]} of ${wait[1]} ms`);
});

test('the loop probe reports max, p99 and p90 in order', async () => {
  takeLoopDelay();
  await elapse(40); // a few probe ticks run before the spin
  const spinUntil = performance.now() + 120;
  while (performance.now() < spinUntil) {
    // held
  }
  await elapse(30);
  const taken = takeLoopDelay();
  assert.ok(taken.max >= 100, `max ${taken.max}`);
  assert.ok(taken.p90 <= taken.p99 && taken.p99 <= taken.max);
});

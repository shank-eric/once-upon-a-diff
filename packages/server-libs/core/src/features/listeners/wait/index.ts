// The once-upon-listen skill leans on this order: handed over, due timeout, session end, story's stop, repo's stop.
import { openListening } from './wait-start.ts';
import { listen } from './loop.ts';
import type { WaitOptions, WaitOutcome } from './types.ts';

export { pollMsOf } from './poll.ts';
export type { WaitOptions, WaitOutcome } from './types.ts';

/** Throws for a bad --repo or a --story it can't resolve, before it beats. */
export async function wait(home: string, opts: WaitOptions): Promise<WaitOutcome> {
  const listening = openListening(home, opts);
  try {
    return await listen(listening);
  } finally {
    clearInterval(listening.heartbeat); // an error mustn't leave the heartbeat running
  }
}

/*
 * `once-upon wait`: the listener a Claude session runs as a background task. It beats (the panel's "listening" light), blocks
 * until a request arrives, and returns what it took, or why it stopped. Printing is the CLI's (cli/commands/inbox.ts).
 *
 * A story's own wait (`--story`) takes that story's questions ahead of a repo-wide one: see the routing rule in
 * queues/requests/conversation.ts. With build_request in its type, it takes the story's Rebuild requests the same way
 * (queues/requests/builds/index.ts). Fix requests (fix_request in the type) are routed the same way too, from the queue in
 * queues/requests/fixes/index.ts. A story's wait keeps waiting while the story exists, however long no page shows it, and stops itself only
 * when the story is deleted (auto-stop.ts), unless --no-auto-stop or --keep. A repo's wait stops once none of its stories has
 * been shown, or when the board's Stop listening asks; --keep (a listener started by hand) skips only the idle stop, so the
 * board's Stop listening still ends it, which --no-auto-stop does not. Any wait with a Claude session also stops once that
 * session's Claude process has ended, or the session has been idle for an hour by Claude Code's registry entry (two looks in
 * a row, even with --keep or --no-auto-stop).
 *
 * The order inside one pass is the contract the once-upon-listen skill leans on: what was handed over wins over a due timeout,
 * a due timeout over a story's stop, and that over the repo's.
 */
import { openListening } from './wait-start.ts';
import { listen } from './wait-loop.ts';
import type { WaitOptions, WaitOutcome } from './wait-types.ts';

export { pollMsOf } from './wait-poll.ts';
export type { WaitOptions, WaitOutcome } from './wait-types.ts';

/**
 * Waits for the next request this listener takes, and returns it (or why it stopped). Throws for a bad --repo or a --story it
 * can't resolve, before it beats.
 */
export async function wait(home: string, opts: WaitOptions): Promise<WaitOutcome> {
  const listening = openListening(home, opts);
  try {
    return await listen(listening);
  } finally {
    clearInterval(listening.heartbeat); // an error mustn't leave the heartbeat running
  }
}

// Only an action name and a count are sent, never text.
import type { ActionName, UsageAnswer } from '@once-upon-a-diff/terms/usage-actions';

/** Sends a batch; resolves to the bridge's answer, or null when it did not get there. */
export type SendCounts = (counts: Record<string, number>) => Promise<UsageAnswer | null>;

const EVERY_MS = 60_000;
/** Names kept while the bridge is down, so a long outage cannot grow the batch without bound. */
const MAX_PENDING = 200;

async function sendOrNull(
  send: SendCounts,
  batch: Record<string, number>,
): Promise<UsageAnswer | null> {
  try {
    return await send(batch);
  } catch {
    return null;
  }
}

export function createUsage(send: SendCounts, everyMs = EVERY_MS) {
  let pending: Record<string, number> = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  let off = false;
  let sending = false;

  async function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (off || sending || Object.keys(pending).length === 0) {
      return;
    }
    const batch = pending;
    pending = {};
    sending = true;
    const answer = await sendOrNull(send, batch);
    sending = false;
    if (answer?.on === false) {
      off = true;
      pending = {};
      return;
    }
    if (!answer) {
      // not delivered: put it back for the next try
      putBack(batch);
      schedule();
    }
  }

  function putBack(batch: Record<string, number>): void {
    for (const [name, total] of Object.entries(batch)) {
      if (name in pending || Object.keys(pending).length < MAX_PENDING) {
        pending[name] = (pending[name] ?? 0) + total;
      }
    }
  }

  function schedule() {
    if (!timer && !off) {
      timer = setTimeout(() => void flush(), everyMs);
    }
  }

  return {
    /** Counts one use of a UI-only action. */
    count(name: ActionName): void {
      if (off) {
        return;
      }
      pending[name] = (pending[name] ?? 0) + 1;
      schedule();
    },
    /** Sends what is pending now (the tab is being hidden). */
    flush,
  };
}

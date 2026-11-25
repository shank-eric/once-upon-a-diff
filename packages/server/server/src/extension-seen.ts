import { writeExtensionSeen } from '@once-upon-a-diff/core/orchestration/bridge/bridge';
import { SEEN_WRITE_MS } from '@once-upon-a-diff/terms/timing';
import type { App } from './types.ts';

/** Records when the extension last talked to the bridge, in memory and (at most every SEEN_WRITE_MS) in the home, for `once-upon doctor` and the status light. */
export function extensionSeer({ home, app }: { home: string; app: App }) {
  let extensionWritten = 0;
  const seeExtension = (origin: string) => {
    app.extensionSeen = { at: new Date().toISOString(), origin };
    if (Date.now() - extensionWritten > SEEN_WRITE_MS) {
      extensionWritten = Date.now();
      try {
        writeExtensionSeen(home, app.extensionSeen);
      } catch {
        /* not worth failing a request over */
      }
    }
  };

  return seeExtension;
}

import { announceChange } from '../change-signal.ts';
import { runVoiceCtl, waits, type CtlResult } from './ctl.ts';

/** How old a good answer may get before a build starts a refresh in the background (about one board poll). */
export const STATUS_FRESH_MS = 2 * 1000;
/** After voice_ctl failed to answer status, how long the board does not ask again. */
export const STATUS_RETRY_MS = 10 * 1000;

/** The last answer (null for a failed call) and when it came in (the call's end, epoch ms). */
const statusKept = new Map<string, { value: CtlResult | null; at: number }>();
const statusRunning = new Map<string, Promise<void>>();
/** Bumped when the board forgets, so a call that started before does not store what it saw. */
let statusGeneration = 0;

/** The forget count now: a call that started under an older one does not store what it saw. */
export const generation = (): number => statusGeneration;

function refreshStatus(larmorDir: string): Promise<void> {
  const running = statusRunning.get(larmorDir);
  if (running) {
    return running;
  }
  const started = statusGeneration;
  const call: Promise<void> = runVoiceCtl(larmorDir, 'status')
    .catch(() => null)
    .then((value) => {
      // the call's own entry always goes; its answer is kept only if the board did not forget or learn better meanwhile
      if (statusRunning.get(larmorDir) === call) {
        statusRunning.delete(larmorDir);
      }
      if (started === statusGeneration) {
        const before = statusKept.get(larmorDir);
        statusKept.set(larmorDir, { value, at: Date.now() });
        // a build used the old answer: the next poll must have this one
        if (before && JSON.stringify(before.value) !== JSON.stringify(value)) {
          announceChange();
        }
      }
    });
  statusRunning.set(larmorDir, call);
  return call;
}

/**
 * What Larmor's voice_ctl last said voice and phone mode are doing, or null when it cannot say (no checkout, it failed, timed
 * out or printed nothing usable: the board then shows voice as off). The board does not wait for voice_ctl: a build uses the
 * last answer, and when that is older than a poll (a failure: 10 s) starts one refresh in the background, one at a time. Only
 * with no answer at all does a build wait, and for a second at most (the cold wait, which a test may widen with
 * setVoiceWaits). Never rejects.
 */
export function voiceState(larmorDir: string): Promise<CtlResult | null> {
  const kept = statusKept.get(larmorDir);
  if (kept) {
    if (Date.now() - kept.at >= (kept.value ? STATUS_FRESH_MS : STATUS_RETRY_MS)) {
      void refreshStatus(larmorDir);
    }
    return Promise.resolve(kept.value);
  }
  const call = refreshStatus(larmorDir);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), waits.coldWaitMs);
    void call.then(() => {
      clearTimeout(timer);
      resolve(statusKept.get(larmorDir)?.value ?? null);
    });
  });
}

/**
 * After the board ran a voice_ctl command: its result carries the state after the command, so it is the new answer (the next
 * build needs no call), and any status call already running, which may have read the state before the command, is dropped.
 */
export function rememberVoiceState(larmorDir: string, result: CtlResult): void {
  statusGeneration += 1;
  statusRunning.clear();
  statusKept.set(larmorDir, { value: result, at: Date.now() });
}

/** Forget what voice_ctl last said, and any call already running: the next build asks again. */
export function forgetStatus(): void {
  statusGeneration += 1;
  statusKept.clear();
  statusRunning.clear();
}

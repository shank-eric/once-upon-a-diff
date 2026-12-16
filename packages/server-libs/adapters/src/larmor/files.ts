import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CtlResult } from './ctl.ts';

export interface VoiceFiles {
  session: string;
  /** voice mode is on right now; false when it ended and the session is only remembered from today */
  on: boolean;
  name: string | null;
  paused: boolean;
  /** epoch ms, 0 when it never has */
  lastListen: number;
  lastSpeak: number;
}

/** True when the epoch-ms times fall on the same local calendar day. */
function sameDay(first: number, second: number): boolean {
  return new Date(first).toDateString() === new Date(second).toDateString();
}

/** The last voice session when its last activity was today, else null. */
function todaysSession(state: CtlResult, now: number): string | null {
  const last = state.lastVoice;
  // today is judged by the last activity: voice ending sets `since` (its end time), so a voice that started before
  // midnight and ended after it still counts, while one on right now always does (the live branch)
  if (!last || !sameDay(Math.max(last.at, state.since ?? 0), now)) {
    return null;
  }
  return last.session;
}

/**
 * The voice session once voice has started in it: while voice mode is on (voice_ctl names it), and after it ends, for the
 * rest of that local day (the last session that took voice mode), as `on: false`. Null before any voice today, and when
 * voice_ctl gave no answer (`state` null): voice is then unknown, which the board shows as off.
 */
export function readVoice(state: CtlResult | null, now: number = Date.now()): VoiceFiles | null {
  if (!state) {
    return null;
  }
  const live = state.voiceOn && !!state.sessionId;
  const session = live ? (state.sessionId as string) : todaysSession(state, now);
  if (session === null) {
    return null;
  }
  return {
    session,
    on: live,
    name: state.name,
    paused: state.paused,
    lastListen: live ? (state.lastListen ?? 0) : 0,
    lastSpeak: live ? (state.lastSpeak ?? 0) : 0,
  };
}

/** Whether the Larmor checkout has what voice_ctl runs: its venv python and app/voice_ctl.py. */
export function ctlReady(larmorDir: string): boolean {
  return (
    existsSync(path.join(larmorDir, '.venv-app', 'bin', 'python')) &&
    existsSync(path.join(larmorDir, 'app', 'voice_ctl.py'))
  );
}

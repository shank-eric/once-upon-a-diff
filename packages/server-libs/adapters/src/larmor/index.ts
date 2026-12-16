/*
 * Larmor (voice mode for Claude Code), through its own `voice_ctl` script, and nothing else of Larmor's: the board reads none
 * of its files. It asks voice_ctl for what voice is doing and what was said, and tells it to pause, resume,
 * start and stop; Larmor owns the checks and the files.
 *
 * `voice_ctl status` answers `{ok, why, voice: {on, paused, session_id, since, last_listen, last_speak, name,
 * last_voice: {session_id, cwd, at}}}`: voice on (its owner alive), paused, the voice session's id, when voice started (ended,
 * once it is off), when the session last listened and spoke (null while voice is off), the name the session answers to, and the
 * last session that took voice mode (it outlives the end of voice mode).
 * Times are epoch seconds.
 *
 * `voice_ctl log [--since TS] [--limit N] [--session ID]` answers `{ok, why, lines: [...]}`, oldest first: what a session
 * said aloud `{kind: "spoken", at, text, id, session_id, status}` (`at` is when it was queued, and its status changes later)
 * and what you said `{kind: "turn", at, text, channel, id}`.
 */
import { forgetLog } from './log.ts';
import { forgetStatus } from './status.ts';

export { ctlReady, readVoice, type VoiceFiles } from './files.ts';
export {
  runVoiceCtl,
  setVoiceWaits,
  VoiceCtlError,
  type CtlResult,
  type VoiceCommand,
  type VoiceWaits,
} from './ctl.ts';
export { rememberVoiceState, STATUS_FRESH_MS, voiceState } from './status.ts';
export { isVoiceSession } from './log-fetch.ts';
export { voiceLines, voiceLinesNow } from './log.ts';

/** Forget what voice_ctl last said, and any call already running, after a command whose result is unknown: the next build asks again. */
export function forgetProbes(): void {
  forgetStatus();
  forgetLog();
}

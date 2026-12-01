/*
 * Larmor (voice mode for Claude Code), through its own `voice_ctl` script, and nothing else of Larmor's: the board reads none
 * of its files. It asks voice_ctl for what voice and phone mode are doing and what was said, and tells it to pause, resume,
 * start, stop and run phone mode; Larmor owns the checks, the files and the bridge.
 *
 * `voice_ctl status` answers `{ok, why, away, bridge, voice: {on, paused, session_id, since, last_listen, last_speak, name,
 * last_voice: {session_id, cwd, at}}}`: voice on (its owner alive), paused, the voice session's id, when voice started (ended,
 * once it is off), when the session last listened and spoke (null while voice is off), the name the session answers to, the
 * last session that took voice mode (it outlives the end of voice mode), phone mode on, and whether the phone bridge runs.
 * Times are epoch seconds.
 *
 * `voice_ctl log [--since TS] [--limit N] [--session ID]` answers `{ok, why, lines: [...]}`, oldest first: what a session
 * said aloud `{kind: "spoken", at, text, id, session_id, status}` (`at` is when it was queued, and its status changes later)
 * and what you said `{kind: "turn", at, text, channel, id}`.
 */
import { forgetLog } from './log.ts';
import { forgetStatus } from './status.ts';

export { phoneReady, readVoice, type VoiceFiles } from './files.ts';
export {
  runVoiceCtl,
  setVoiceWaits,
  VoiceCtlError,
  type CtlResult,
  type PhoneCommand,
  type VoiceCommand,
  type VoiceWaits,
} from './ctl.ts';
export { rememberVoiceState, STATUS_FRESH_MS, voiceState } from './status.ts';
export { isVoiceSession, voiceLines, voiceLinesNow } from './log.ts';

/** Forget what voice_ctl last said, and any call already running, after a command whose result is unknown: the next build asks again. */
export function forgetProbes(): void {
  forgetStatus();
  forgetLog();
}

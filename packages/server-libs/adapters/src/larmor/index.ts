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

import type { VoiceFiles } from '@once-upon-a-diff/adapters/larmor';
import type { VoiceStatus } from '@once-upon-a-diff/contracts/types';

/** How soon after it spoke the session counts as still speaking. */
const SPEAKING_MS = 20 * 1000;

/** Paused wins, so Resume is offered; a busy session is working whatever it last said. */
export function voiceStatus(files: VoiceFiles, busy: boolean, now: number): VoiceStatus {
  if (!files.on) {
    return 'ended';
  }
  if (files.paused) {
    return 'paused';
  }
  if (!busy && files.lastListen >= files.lastSpeak && files.lastListen > 0) {
    return 'listening';
  }
  if (files.lastSpeak > files.lastListen && now - files.lastSpeak < SPEAKING_MS) {
    return 'speaking';
  }
  return busy ? 'working' : 'listening';
}

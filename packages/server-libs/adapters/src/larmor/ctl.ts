import { execFile } from 'node:child_process';
import path from 'node:path';

/** The subcommands of Larmor's `voice_ctl` the board runs with runVoiceCtl, and `log`, which has its own function (runVoiceLog). */
export type PhoneCommand = 'phone-on' | 'phone-off' | 'bridge-stop';
export type VoiceCommand = PhoneCommand | 'start' | 'stop' | 'status' | 'pause' | 'resume';

const CTL_COMMANDS: readonly string[] = [
  'phone-on',
  'phone-off',
  'bridge-stop',
  'start',
  'stop',
  'status',
  'pause',
  'resume',
];

/** voice_ctl waits for the bridge to listen after phone-on, up to about 10 s. */
const CTL_TIMEOUT_MS = 30 * 1000;
/** status, pause and resume read and write a file: each is over in well under a second. The board polls status, so it never waits long. */
const QUICK_TIMEOUT_MS = 3 * 1000;
/**
 * start scans the sessions, types into iTerm and waits up to 15 s for voice (after a pause it cleared, up to 8 s more for the
 * engine), with each iTerm or ps call allowed 5 s: about 40 s in the worst case. The kill must not come after /larmor was typed.
 */
const START_TIMEOUT_MS = 70 * 1000;

/**
 * The two waits a test may widen with setVoiceWaits (production never calls it): how long a build with no answer yet waits for
 * voice_ctl before going on without it, and the kill of each quick call (status, log, pause, resume). A test on a loaded
 * machine can need longer than either for the fake voice_ctl, a node process, to start; the defaults are the board's own.
 */
export interface VoiceWaits {
  coldWaitMs: number;
  quickTimeoutMs: number;
  /** how long a build with stale lines and voice on waits for the refresh (a voice_ctl log is 70 to 90 ms) before going on with them */
  freshWaitMs: number;
}
const DEFAULT_WAITS: VoiceWaits = {
  coldWaitMs: 1000,
  quickTimeoutMs: QUICK_TIMEOUT_MS,
  freshWaitMs: 250,
};
export let waits: VoiceWaits = DEFAULT_WAITS;
/** For tests only: widen the cold wait and the quick-call kill, or pass null for the board's own. */
export function setVoiceWaits(next: Partial<VoiceWaits> | null): void {
  waits = next ? { ...DEFAULT_WAITS, ...next } : DEFAULT_WAITS;
}

function timeoutOf(command: VoiceCommand): number {
  if (command === 'start') {
    return START_TIMEOUT_MS;
  }
  return command === 'status' || command === 'pause' || command === 'resume'
    ? waits.quickTimeoutMs
    : CTL_TIMEOUT_MS;
}

/** The last non-empty line of some output (a Python traceback ends with its reason), cut to a short message. */
function lastLine(text: string): string {
  const line = text.trim().split('\n').pop()?.trim() ?? '';
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

/** Larmor's voice_ctl failed or printed nothing the board can use. The board answers it as a 502. */
export class VoiceCtlError extends Error {}

export interface CtlResult {
  ok: boolean;
  why: string;
  /** phone mode is on */
  away: boolean;
  /** the phone bridge runs */
  bridge: boolean;
  /** voice mode is on, after the command ran */
  voiceOn: boolean;
  paused: boolean;
  /** the voice session's id while voice is on, once Larmor has recorded it */
  sessionId: string | null;
  /** epoch ms: when voice started, or ended once it is off */
  since: number | null;
  /** epoch ms: null while voice is off */
  lastListen: number | null;
  lastSpeak: number | null;
  /** the name the voice session answers to */
  name: string | null;
  /** the last session that took voice mode (it outlives the end of voice mode); null when Larmor has none usable */
  lastVoice: { session: string; cwd: string | null; at: number } | null;
}

/** Epoch seconds from voice_ctl as epoch ms, null when it is not a finite number. */
export function millis(seconds: unknown): number | null {
  return typeof seconds === 'number' && Number.isFinite(seconds) ? seconds * 1000 : null;
}

/** One voice_ctl call: runs the venv python from Larmor's checkout (no shell) and returns the JSON object on its last line. */
export function execCtl(
  larmorDir: string,
  args: string[],
  timeoutMs: number,
  label: string,
): Promise<Record<string, unknown>> {
  const python = path.join(larmorDir, '.venv-app', 'bin', 'python');
  return new Promise((resolve, reject) => {
    execFile(
      python,
      ['app/voice_ctl.py', ...args],
      { cwd: larmorDir, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const line = String(stdout).trim().split('\n').pop() ?? '';
        try {
          const got = JSON.parse(line) as Record<string, unknown> | null;
          if (got && typeof got === 'object' && typeof got.ok === 'boolean') {
            return resolve(got);
          }
        } catch {
          /* no result line */
        }
        reject(
          new VoiceCtlError(
            err
              ? `Larmor's voice_ctl ${label} failed: ${lastLine(String(stderr)) || err.message.split('\n')[0]}`
              : `Larmor's voice_ctl ${label} printed no result`,
          ),
        );
      },
    );
  });
}

/**
 * Runs `python app/voice_ctl.py <command>` from Larmor's checkout with its own venv python (no shell, a fixed list of
 * commands, a timeout) and returns the one JSON line it prints. Larmor owns the checks and the bridge; the board only asks.
 */
export function runVoiceCtl(
  larmorDir: string,
  command: VoiceCommand,
  session?: string,
): Promise<CtlResult> {
  if (!CTL_COMMANDS.includes(command)) {
    throw new Error(`not an allowed voice_ctl command: ${command}`);
  }
  // a session id goes only to start, and only in the id's own shape (execFile, so no shell either way)
  if (
    session !== undefined &&
    (command !== 'start' || !/^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/.test(session))
  ) {
    throw new Error(`not an allowed voice_ctl argument for ${command}`);
  }
  return execCtl(
    larmorDir,
    [command, ...(session ? [session] : [])],
    timeoutOf(command),
    command,
  ).then((got) => {
    const voice = (got.voice && typeof got.voice === 'object' ? got.voice : {}) as Record<
      string,
      unknown
    >;
    const id = voice.session_id;
    const last = voice.last_voice as Record<string, unknown> | null | undefined;
    const lastAt = last && typeof last === 'object' ? millis(last.at) : null;
    return {
      ok: got.ok === true,
      why: typeof got.why === 'string' ? got.why : '',
      away: got.away === true,
      bridge: got.bridge === true,
      voiceOn: voice.on === true,
      paused: voice.paused === true,
      sessionId: typeof id === 'string' && id ? id : null,
      since: millis(voice.since),
      lastListen: millis(voice.last_listen),
      lastSpeak: millis(voice.last_speak),
      name: typeof voice.name === 'string' && voice.name.trim() ? voice.name.trim() : null,
      // a last voice without a usable time is no last voice
      lastVoice:
        last &&
        typeof last === 'object' &&
        typeof last.session_id === 'string' &&
        last.session_id &&
        lastAt !== null
          ? {
              session: last.session_id,
              cwd: typeof last.cwd === 'string' ? last.cwd : null,
              at: lastAt,
            }
          : null,
    };
  });
}

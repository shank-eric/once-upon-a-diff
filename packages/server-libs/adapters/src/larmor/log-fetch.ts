import type { BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import { execCtl, millis, VoiceCtlError, waits } from './ctl.ts';

const SPOKEN_STATUSES = [
  'queued',
  'spoken',
  'cut_off',
  'not_spoken_paused',
  'not_spoken_loading',
  'not_spoken_failed',
  'not_spoken_away',
] as const;

/** Whether `session` is a voice session id voice_ctl log may be asked about. */
export const isVoiceSession = (session: string): boolean =>
  /^[A-Za-z0-9._][A-Za-z0-9._:-]{0,199}$/.test(session);

/** A spoken line's status when it is one the panel knows. */
const spokenStatus = (value: unknown): BoardVoiceLine['status'] =>
  SPOKEN_STATUSES.find((known) => known === value);

/** What a spoken line carries besides its words: its id and, when it is one the panel knows, its status. */
const spokenFields = (id: string | undefined, status: unknown): Partial<BoardVoiceLine> =>
  id ? { id, status: spokenStatus(status) } : {};

const WHO: Record<string, BoardVoiceLine['who']> = { spoken: 'voice', turn: 'you' };

/** What a line must have to show: when, who said it and its words. Null for one that says nothing usable. */
function usableParts(
  one: Record<string, unknown>,
): { when: number; speaker: BoardVoiceLine['who']; text: string } | null {
  const when = one && typeof one === 'object' ? millis(one.at) : null;
  const speaker = typeof one?.kind === 'string' ? WHO[one.kind] : undefined;
  const text = typeof one?.text === 'string' ? one.text.trim() : '';
  return when === null || !speaker || !text ? null : { when, speaker, text };
}

/** One line voice_ctl gave as the panel shows it, with the key it is kept under; null for one that says nothing usable. */
function lineOf(one: Record<string, unknown>): { key: string; line: BoardVoiceLine } | null {
  const parts = usableParts(one);
  if (!parts) {
    return null;
  }
  // a line is told by its id when it has one, since a spoken line's status changes under the same id
  const id = typeof one.id === 'string' && one.id ? one.id : undefined;
  const key = `${one.kind}:${id ?? `${parts.when}|${one.text}`}`;
  const line: BoardVoiceLine = { who: parts.speaker, text: parts.text, at: parts.when };
  return { key, line: one.kind === 'spoken' ? { ...line, ...spokenFields(id, one.status) } : line };
}

/** Throws unless the session, the limit and the time are in the shapes voice_ctl log may be asked for. */
function checkLogArgs(session: string, limit: number, sinceSeconds: number | undefined): void {
  if (!isVoiceSession(session)) {
    throw new Error('not an allowed voice_ctl log session');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('not an allowed voice_ctl log limit');
  }
  if (sinceSeconds !== undefined && !Number.isFinite(sinceSeconds)) {
    throw new Error('not an allowed voice_ctl log time');
  }
}

/**
 * Runs `voice_ctl log` for one session and returns its lines as the panel shows them (what it said, then what you said, by
 * time, oldest first). `sinceSeconds` is epoch seconds: only lines after it.
 */
export async function runVoiceLog(
  larmorDir: string,
  session: string,
  limit: number,
  sinceSeconds?: number,
): Promise<{ key: string; line: BoardVoiceLine }[]> {
  checkLogArgs(session, limit, sinceSeconds);
  const got = await execCtl(
    larmorDir,
    [
      'log',
      ...(sinceSeconds === undefined ? [] : ['--since', String(sinceSeconds)]),
      '--limit',
      String(limit),
      '--session',
      session,
    ],
    waits.quickTimeoutMs,
    'log',
  );
  if (!got.ok) {
    throw new VoiceCtlError(`Larmor's voice_ctl log failed: ${String(got.why || 'no reason')}`);
  }
  const lines = Array.isArray(got.lines) ? (got.lines as Record<string, unknown>[]) : [];
  return lines.flatMap((one) => {
    const kept = lineOf(one);
    return kept ? [kept] : [];
  });
}

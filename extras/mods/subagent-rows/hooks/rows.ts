/**
 * The pure half of the subagent-rows mod: text and numbers in, strings out, no I/O and no imports, so a
 * test runs it without Claude Code. Ported from extras/subagent-statusline.py (same patterns and rules);
 * register.ts reads the files and hands the text here.
 */

export interface Beat {
  time: string;
  tag: string;
  step: number;
  total: number;
  label: string;
}

/** The props of an agent row that these functions read. */
export interface RowProps {
  name?: string;
  description?: string;
  label?: string;
  status?: string;
  startTime?: number;
  tokenCount?: number;
}

export interface WaitingAgent {
  name: string;
  time: string;
  question: string;
}

/** The registry's states (contracts OPEN_STATES + END_STATES; subagent-rows-mod.test.ts fails if this list drifts): each clears a waiting row, and a hand-written `[deploying]` or `[note]` line is not one. */
export const LEDGER_STATES = [
  'running',
  'waiting',
  'review',
  'plan',
  'fixing',
  'done',
  'failed',
  'stopped',
];
export const EFFORT_WORDS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const WAITING_COLOR = '#5f87ff'; // iTerm's waiting color; the band sets it as the Text's color prop, never as escapes in the text
/**
 * Columns to leave free beside a row's text. Claude Code's AgentRow `columns` is the row body's width, so
 * the python's 8 (the panel's tree glyphs and padding) should not apply; 2 is a safety margin. If a row
 * wraps or sits short in a live session, change this one number.
 */
export const ROW_MARGIN = 2;

const LEDGER_PATTERN = new RegExp(
  `^- \\[(${LEDGER_STATES.join('|')})\\] sid:(\\w+)(?: lane:\\S+)? (\\S+)(.*)$`,
);
const WAITING_PATTERN =
  /^ — (\d{1,2}:\d{2}(?: [AP]M)?)(?: ET)?, (\d{1,2}\/\d{1,2}) — needs [^:]+:\s*(.*?)(?: — \S.*)?$/;
const MODEL_PATTERN = /^ \(([^)]*)\)/;
const BEAT_PATTERN = /^- (\d{1,2}:\d{2} [AP]M)(?: ET)? (\S+) (\d+)\/(\d+) (\w+)(?::\s*(.*))?$/;

export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const linesOf = (text: string): string[] => text.split('\n').map((line) => line.trim());

/** The beats in the progress file, oldest first, dropping any whose step is outside 1..of. */
export function parseBeats(progressText: string): Beat[] {
  const beats: Beat[] = [];
  for (const line of linesOf(progressText)) {
    const found = BEAT_PATTERN.exec(line);
    if (!found) {
      continue;
    }
    const step = Number(found[3]);
    const total = Number(found[4]);
    if (step >= 1 && step <= total) {
      beats.push({ time: found[1], tag: found[2], step, total, label: found[5] });
    }
  }
  return beats;
}

/** The beat's time today, in epoch ms (beats carry no date), or null. */
export function beatEpoch(beat: Beat, now: number): number | null {
  const clock = /^(\d{1,2}):(\d{2}) ([AP])M$/.exec(beat.time);
  if (!clock) {
    return null;
  }
  const hour = Number(clock[1]);
  if (hour < 1 || hour > 12 || Number(clock[2]) > 59) {
    return null;
  }
  const day = new Date(now);
  day.setHours((hour % 12) + (clock[3] === 'P' ? 12 : 0), Number(clock[2]), 0, 0);
  return day.getTime();
}

/**
 * The newest beat whose tag is in the agent's name or description (not its activity text, which can name
 * other agents). With a positive startTime, a beat timed before the agent started or later than now
 * (another day's) is skipped; a beat is stamped to the minute, so one in the start minute counts.
 */
export function newestBeatFor(row: RowProps, beats: Beat[], now: number): Beat | null {
  const rowSlug = slug(`${row.name ?? ''} ${row.description ?? ''}`);
  const start = typeof row.startTime === 'number' && row.startTime > 0 ? row.startTime : null;
  const isInWindow = (beat: Beat): boolean => {
    if (start === null) {
      return true;
    }
    const stamped = beatEpoch(beat, now);
    return stamped !== null && stamped >= start - 60_000 && stamped <= now + 60_000;
  };
  return (
    [...beats].reverse().find((beat) => rowSlug.includes(slug(beat.tag)) && isInWindow(beat)) ??
    null
  );
}

/** The model on the newest [running] ledger line for `name` (this session's when `sid8` is given), or "". */
export function modelOf(ledgerText: string, name: string, sid8?: string): string {
  let model = '';
  for (const line of linesOf(ledgerText)) {
    const found = LEDGER_PATTERN.exec(line);
    if (!found || found[1] !== 'running' || found[3] !== name) {
      continue;
    }
    if (sid8 && found[2] !== sid8) {
      continue;
    }
    const named = MODEL_PATTERN.exec(found[4]);
    model = named ? named[1].split(',')[0].trim() : '';
    if (EFFORT_WORDS.includes(model)) {
      model = '';
    } // a lone effort word: the run named an effort and no model
  }
  return model;
}

/** Agents whose newest ledger line for this session is [waiting] (a dated one only if it is today's), oldest first. */
export function waitingAgents(ledgerText: string, sid8: string, now: number): WaitingAgent[] {
  if (!sid8) {
    return [];
  }
  const day = new Date(now);
  const today = `${day.getMonth() + 1}/${day.getDate()}`;
  const state = new Map<string, WaitingAgent>();
  for (const line of linesOf(ledgerText)) {
    const found = LEDGER_PATTERN.exec(line);
    if (!found || found[2] !== sid8) {
      continue;
    }
    const name = found[3];
    if (found[1] !== 'waiting') {
      state.delete(name);
      continue;
    }
    const details = WAITING_PATTERN.exec(found[4]);
    if (details && details[2] !== today) {
      continue;
    }
    state.delete(name);
    state.set(name, {
      name,
      time: details ? details[1] : '',
      question: details ? details[3].trim() : found[4].replace(/^[ —]+|[ —]+$/g, ''),
    });
  }
  return [...state.values()];
}

/** Whether a waiting agent is already shown by a running row: its slug is in some listed row's slugified name, description and label. */
export function isListed(agent: WaitingAgent, listed: RowProps[]): boolean {
  return listed
    .filter((row) => (row.status ?? 'running') === 'running')
    .some((row) =>
      slug(`${row.name ?? ''} ${row.description ?? ''} ${row.label ?? ''}`).includes(
        slug(agent.name),
      ),
    );
}

export function formatTokens(count: number | undefined): string {
  if (typeof count !== 'number' || count <= 0) {
    return '';
  }
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k tokens` : `${Math.trunc(count)} tokens`;
}

export function formatElapsed(startMs: number | undefined, now: number): string {
  if (typeof startMs !== 'number' || startMs <= 0) {
    return '';
  }
  const seconds = Math.max(0, Math.floor((now - startMs) / 1000));
  if (seconds >= 3600) {
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  return `${seconds}s`;
}

/** `left` and `right` on one line of `width`, right-justified, `left` cut with an ellipsis when it does not fit. */
function justify(left: string, right: string, width: number): string {
  const room = width - right.length - 2;
  const shown = left.length > room ? `${left.slice(0, Math.max(room - 1, 0))}…` : left;
  return shown + ' '.repeat(Math.max(width - shown.length - right.length, 2)) + right;
}

/** Description, model, step name (with a beat) and current activity on the left; step count, percentage (with a beat), elapsed time and tokens right-justified, like the built-in row. `columns` is the row's width (default 100). */
export function formatBeatRow(
  row: RowProps,
  beat: Beat | null,
  model: string,
  now: number,
  columns?: number,
): string {
  const right = [
    beat ? `${beat.step}/${beat.total} ${Math.round((100 * beat.step) / beat.total)}%` : '',
    formatElapsed(row.startTime, now),
    formatTokens(row.tokenCount),
  ]
    .filter(Boolean)
    .join(' · ');
  const left = [
    row.description || row.name || 'agent',
    model,
    beat?.label,
    (row.label ?? '').trim(),
  ]
    .filter(Boolean)
    .join(' · ');
  return justify(left, right, (columns || 100) - ROW_MARGIN);
}

/** Name, "waiting" and the short question on the left, time on the right (plain text: the band colors it). */
export function formatWaitingLine(agent: WaitingAgent, columns?: number): string {
  const left = [agent.name, 'waiting', agent.question].filter(Boolean).join(' · ');
  return justify(left, agent.time, (columns || 100) - ROW_MARGIN);
}

/** Description and model on the left, elapsed time and tokens right-justified: a row with no beat. */
export const formatPlainRow = (
  row: RowProps,
  model: string,
  now: number,
  columns?: number,
): string => formatBeatRow(row, null, model, now, columns);

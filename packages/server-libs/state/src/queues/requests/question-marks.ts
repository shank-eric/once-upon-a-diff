/**
 * The reviewer's marks on a story's questions (<home>/state/<story id>/questions.json): which ones were dismissed or
 * collapsed, where a rebuild moved them, and which answers were read.
 *
 *   {dismissed: {<question id>: at}, collapsed: {<question id>: true},
 *    moved: {<question id>: step}, moved_key: {<question id>: chapter key}, read: {<question id>: when its answer was last read}}
 *
 * `moved` is where a rebuild put a question asked on a chapter it re-told (0: the Overview), so it shows with the
 * chapter that tells its file now (stories/src/rebuild.ts).
 */
import { DAY_MS, WEEK_DAYS } from '@once-upon-a-diff/terms/retention';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import type { Inbox } from './inbox.ts';

/** A story's marks on its questions (questions.json). */
export interface QaMarks {
  dismissed: Record<string, string>;
  collapsed: Record<string, boolean>;
  moved: Record<string, number>;
  /** the key of the chapter each moved question went to, so a later update that inserts a chapter first leaves it there; none on an old mark (use `moved`) */
  moved_key?: Record<string, string>;
  /** when the reviewer last read each question's answer: an answer newer than this is unread */
  read: Record<string, string>;
  /** Mark unread was clicked: looking at the answer doesn't read it again until Mark read or Mark all read */
  held: Record<string, string>;
}

type QaAction = 'dismiss' | 'restore' | 'collapse' | 'expand' | 'read' | 'unread';

export const QA_ACTIONS: string[] = [
  'dismiss',
  'restore',
  'collapse',
  'expand',
  'read',
  'unread',
] satisfies QaAction[];

const MARKS = 'questions.json';
const marksFile = (home: string, story: string) => stateFile(home, story, MARKS);

/** The story's {dismissed, collapsed, moved} marks, empty for an unknown or odd id. */
export function readQaMarks(home: string, story: string | null | undefined): QaMarks {
  if (!STORY_ID_RE.test(String(story || ''))) {
    return { dismissed: {}, collapsed: {}, moved: {}, read: {}, held: {} };
  }
  const saved = readJson<Partial<QaMarks>>(marksFile(home, story as string), {}) || {};
  return {
    dismissed: saved.dismissed || {},
    collapsed: saved.collapsed || {},
    moved: saved.moved || {},
    ...(saved.moved_key ? { moved_key: saved.moved_key } : {}),
    read: saved.read || {},
    held: saved.held || {},
  };
}

/** A rebuild moved these questions: {<question id>: step}, and `keys` is the key of the chapter each went to (none for the Overview). */
export function moveQuestions(
  home: string,
  story: string,
  moves: Record<string, number>,
  keys: Record<string, string> = {},
): void {
  if (!Object.keys(moves).length || !STORY_ID_RE.test(String(story || ''))) {
    return;
  }
  const marks = readQaMarks(home, story);
  Object.assign(marks.moved, moves);
  const moveKeys = marks.moved_key || {};
  for (const id of Object.keys(moves)) {
    if (keys[id]) {
      moveKeys[id] = keys[id];
    } else {
      delete moveKeys[id];
    }
  }
  if (Object.keys(moveKeys).length) {
    marks.moved_key = moveKeys;
  }
  writeJsonAtomic(stateFileToWrite(home, story, MARKS), marks);
}

/** A time a client says it has seen up to, as the ISO string to keep, or null when it isn't one (or is in the future). */
function seenTime(value: unknown, now: number): string | null {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? null : new Date(Math.min(time, now)).toISOString();
}

/** What a client adds to a read: the newest answer it showed for each question, and that it was looked at without a click. */
export interface ReadOptions {
  /** {<question id>: the `at` of the newest answer drawn}: the mark is that, not the time the request arrives */
  seen?: Record<string, unknown> | null;
  /** the panel marked it by itself (the answer sat in view), so it leaves a held question alone */
  auto?: boolean;
}

/** What one mark step needs: the time, what the client saw, and whether the panel marked it by itself. */
interface MarkContext {
  now: string;
  nowMs: number;
  seen: Record<string, unknown> | null;
  auto: boolean;
}

/** A read keeps the newest answer the client says it saw and never moves a mark back; an auto read leaves a held question alone. */
function markRead(marks: QaMarks, id: string, { now, nowMs, seen, auto }: MarkContext): void {
  if (auto && marks.held[id]) {
    return;
  }
  const upto = seenTime(seen?.[id], nowMs) ?? now;
  const before = Date.parse(marks.read[id] || '') || 0;
  marks.read[id] = Date.parse(upto) > before ? upto : marks.read[id];
  if (!auto) {
    delete marks.held[id];
  }
}

/** The last action, `expand`, and the fallback. */
function markUncollapsed(marks: QaMarks, id: string): void {
  delete marks.collapsed[id];
}

/** What each of QA_ACTIONS does to one question's marks. */
const MARK_STEPS: Record<string, (marks: QaMarks, id: string, context: MarkContext) => void> = {
  dismiss: (marks, id, { now }) => {
    marks.dismissed[id] = now;
  },
  read: markRead,
  unread: (marks, id, { now }) => {
    marks.read[id] = NEVER_READ; // unread whatever its age
    marks.held[id] = now;
  },
  restore: (marks, id) => {
    delete marks.dismissed[id];
  },
  collapse: (marks, id) => {
    marks.collapsed[id] = true;
  },
};

/** One of QA_ACTIONS applied to question ids, with what a read adds. */
export interface MarkRequest extends ReadOptions {
  action: string;
  ids: string[];
}

/**
 * Applies one of QA_ACTIONS to the question ids, and returns the marks. A read keeps the newest answer the client says
 * it saw (never the time of the request, so an answer that arrived in between stays unread) and never moves a mark
 * back. An unread holds the question unread until an explicit read.
 */
export function applyMarks(
  home: string,
  story: string,
  { action, ids, seen = null, auto = false }: MarkRequest,
): QaMarks {
  if (!QA_ACTIONS.includes(action)) {
    throw new Error(`unknown action ${action}`);
  }
  const marks = readQaMarks(home, story);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const step = MARK_STEPS[action] ?? markUncollapsed;
  for (const id of ids) {
    step(marks, id, { now, nowMs, seen, auto });
  }
  writeJsonAtomic(stateFileToWrite(home, story, MARKS), marks);
  return marks;
}

/** Applies one of QA_ACTIONS to the question ids, with no read options (see applyMarks). */
export const markQuestions = (
  home: string,
  story: string,
  action: string,
  ids: string[],
): QaMarks => applyMarks(home, story, { action, ids });

/** The mark `unread` leaves: older than any answer, so the answer is unread whatever its age. */
const NEVER_READ = new Date(0).toISOString();

/** An answer nobody has marked read counts as unread for this long, so old stories don't light up. */
export const UNREAD_DAYS = WEEK_DAYS;

/** What a question needs to be judged unread: when it was asked, its answers, and whether it was dismissed. */
interface Judged {
  id: string;
  answers: { at: string }[];
}

/**
 * Whether the question has an answer the reviewer hasn't read: one newer than the question's read mark, or, with no
 * mark, one under UNREAD_DAYS old. A dismissed question has nothing unread.
 */
export function isUnread(question: Judged, marks: QaMarks, now = Date.now()): boolean {
  if (!question.answers.length || marks.dismissed[question.id]) {
    return false;
  }
  const latest = Math.max(...question.answers.map((answer) => Date.parse(answer.at) || 0));
  const mark = marks.read[question.id];
  if (mark) {
    return latest > (Date.parse(mark) || 0);
  }
  return now - latest < UNREAD_DAYS * DAY_MS;
}

/** How many questions of each story have an unread answer: {<story id>: n}, only stories with some. */
export function unreadAnswers(home: string, inbox: Inbox, now = Date.now()): Map<string, number> {
  const counts = new Map<string, number>();
  const marks = new Map<string, QaMarks>();
  for (const question of inbox.questions()) {
    if (!question.answers.length) {
      continue;
    }
    if (!marks.has(question.story)) {
      marks.set(question.story, readQaMarks(home, question.story));
    }
    if (isUnread(question, marks.get(question.story) as QaMarks, now)) {
      counts.set(question.story, (counts.get(question.story) || 0) + 1);
    }
  }
  return counts;
}

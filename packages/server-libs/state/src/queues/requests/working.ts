/**
 * "Being changed": a Claude session tells the bridge which of a story's files it's changing (`once-upon working`),
 * and the panel dims them, and the chapters that tell them, until it's done.
 *
 *   <home>/state/<story id>/working.json  {marks: {<consumer>: {consumer, files: [{path, ranges: [[start, end]]}],
 *                                          request, started_at, at}}, done: [{consumer, sha, files, at}]}
 *
 * A mark lasts until its session clears it (`working --done`, or `fixed`), and expires when the session goes quiet:
 * no `working` call for SESSION_QUIET_MS, or its listener (the wait of the same consumer) stopped beating.
 */
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { listeners } from '../../records/listeners/listeners.ts';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import type { LineRanges, WorkingMark } from '@once-upon-a-diff/contracts/types';
import type { Listener } from '../../records/listeners/listeners.ts';

/** A mark as working.json keeps it. */
export interface StoredMark extends WorkingMark {
  files: { path: string; ranges: LineRanges }[];
  request: string | null;
}

/** working.json: the standing marks, by consumer, and the last few cleared. */
interface Working {
  marks: Record<string, StoredMark>;
  done: { consumer: string; sha: string | null; files: StoredMark['files']; at: string }[];
}

const DONE_KEPT = 5;
const MAX_FILES = 200;

const WORKING = 'working.json';
const workingFile = (home: string, story: string) => stateFile(home, story, WORKING);

function readWorking(home: string, story: string): Working {
  if (!STORY_ID_RE.test(String(story || ''))) {
    return { marks: {}, done: [] };
  }
  const saved = readJson<Partial<Working>>(workingFile(home, story), {}) || {};
  return { marks: saved.marks || {}, done: saved.done || [] };
}

function saveWorking(home: string, story: string, working: Working): void {
  writeJsonAtomic(stateFileToWrite(home, story, WORKING), working);
}

/**
 * `a.js,b.js:10-40,b.js:90` as [{path, ranges}]: files split on commas, each with an optional line or range after a
 * colon. A file named twice keeps every range.
 */
export function parseFiles(spec: unknown): StoredMark['files'] {
  const byPath = new Map<string, StoredMark['files'][number]>();
  for (const part of String(spec || '').split(',')) {
    const match = /^\s*(.+?)(?::(\d+)(?:-(\d+))?)?\s*$/.exec(part);
    if (!match) {
      continue;
    }
    const rel = match[1].replace(/^\.\//, '');
    if (!byPath.has(rel)) {
      byPath.set(rel, { path: rel, ranges: [] });
    }
    if (match[2]) {
      const start = Number(match[2]);
      const end = match[3] ? Math.max(start, Number(match[3])) : start;
      byPath.get(rel)!.ranges.push([start, end]);
    }
  }
  return [...byPath.values()].slice(0, MAX_FILES);
}

/**
 * Is this mark still standing? Not when it's older than SESSION_QUIET_MS, nor when its session's listener has gone: it
 * beat after the mark was made and isn't live now. A listener of the same name that went quiet before the mark
 * (an old wait) doesn't count.
 */
function markLive(
  mark: Pick<WorkingMark, 'consumer' | 'at' | 'started_at'>,
  beats: Pick<Listener, 'consumer' | 'live' | 'at'>[],
  now = Date.now(),
): boolean {
  if (!(now - Date.parse(mark.at) < SESSION_QUIET_MS)) {
    return false;
  }
  const listener = beats.find((beat) => beat.consumer === mark.consumer);
  const gone = listener && !listener.live && Date.parse(listener.at) >= Date.parse(mark.started_at);
  return !gone;
}

type MarkSaid = { files?: StoredMark['files'] | null; request?: string | null };

/** The mark `consumer` says it holds now: what it said, else what it said before. */
function markOf(
  consumer: string,
  before: StoredMark | undefined,
  { files = null, request = null }: MarkSaid,
  now: string,
): StoredMark {
  return {
    consumer,
    files: files || (before as StoredMark).files, // there's one or the other (setMark checks it)
    request: request || before?.request || null,
    started_at: before?.started_at || now,
    at: now,
  };
}

/**
 * Says `consumer` is changing these files of the story (replacing what it said before), or, with no files, that
 * it's still at it (a heartbeat). Returns the mark.
 */
export function setMark(
  home: string,
  story: string,
  consumer: string,
  said: MarkSaid = {},
): StoredMark {
  const working = readWorking(home, story);
  const before = working.marks[consumer];
  if (!said.files && !before) {
    throw new Error(
      `${consumer} has no "being changed" mark on ${story}; say which files with --files`,
    );
  }
  working.marks[consumer] = markOf(consumer, before, said, new Date().toISOString());
  saveWorking(home, story, working);
  return working.marks[consumer];
}

/**
 * Clears `consumer`'s mark, with the commit it ended in. With no mark of its own and exactly one on the story, that
 * one is cleared. Returns the cleared mark, or null when there was none.
 */
export function clearMark(
  home: string,
  story: string,
  consumer: string,
  { sha = null }: { sha?: string | null } = {},
): StoredMark | null {
  const working = readWorking(home, story);
  let key: string | null = consumer in working.marks ? consumer : null;
  if (!key && Object.keys(working.marks).length === 1) {
    key = Object.keys(working.marks)[0];
  }
  if (!key) {
    return null;
  }
  const mark = working.marks[key];
  delete working.marks[key];
  const clearedAt = new Date().toISOString();
  working.done = [
    { consumer: mark.consumer, sha, files: mark.files, at: clearedAt },
    ...working.done,
  ].slice(0, DONE_KEPT);
  saveWorking(home, story, working);
  return mark;
}

/** The story's standing marks, oldest first, and the last one cleared: {marks, last}. */
export function workingOf(
  home: string,
  story: string,
  { beats = null, now = Date.now() }: { beats?: Listener[] | null; now?: number } = {},
) {
  const working = readWorking(home, story);
  const known = beats || listeners(home, now);
  const marks = Object.values(working.marks)
    .filter((mark) => markLive(mark, known, now))
    .sort((first, second) => String(first.started_at).localeCompare(second.started_at));
  return { marks, last: working.done[0] || null };
}

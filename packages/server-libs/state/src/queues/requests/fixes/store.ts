/** fixes.json as a queue, and a story's notes kept in line with it (fixes/index.ts has the whole picture). */
import path from 'node:path';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import {
  readFixRequest,
  type FixRequest,
  type RequestNote,
} from '@once-upon-a-diff/contracts/files/schemas';
import { strictFixRequest } from '@once-upon-a-diff/contracts/files/strict';
import type { LocalNote } from '@once-upon-a-diff/contracts/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { ServedStory } from '@once-upon-a-diff/stories/types';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { RequestQueue } from '../queue.ts';

/** A note as a fix request carries it to the session, and a fix request as fixes.json keeps it: the contracts package's formats (contracts/src/files/schemas.ts). */
export type { RequestNote, FixRequest };

/** The story a note or a request is about: its id, meta.json and ref. */
export type NoteStory = Pick<ServedStory, 'id' | 'meta' | 'ref'>;

/** A claim is written again no more often than this (a wait refreshes it every few seconds). */
const REFRESH_EVERY_MS = 60_000;

/** An error the bridge answers with its HTTP status. */
export const failure = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

export const fixesFile = (home: string) => path.join(home, 'fixes.json');
/**
 * fixes.json as a queue: a wait's claim on a fix request lasts until it's reported on or taken back, or until the claimant
 * goes quiet for SESSION_QUIET_MS (terms/liveness). `refreshed_at` is the last sign of life: `once-upon working` and the
 * claimant's own waits (`refreshFixClaims`) write it, so a long fix of a live session stays its own.
 */
export const fixesQueue = (home: string) =>
  new RequestQueue<FixRequest>(fixesFile(home), {
    claimFreshMs: SESSION_QUIET_MS,
    refreshable: true,
    check: readFixRequest,
    strict: strictFixRequest,
  });

/** Is this pending fix request held by a session whose claim is still fresh? (Not when it went quiet: then it is queued again.) */
export const isFixClaimed = (request: FixRequest, now = Date.now()): boolean =>
  request.status === 'pending' && !!request.claimed_by && !fixesQueue('').queued(request, now);

/** Does this pending fix request belong to `consumer`'s claim? */
const heldBy = (request: FixRequest, consumer: string) =>
  request.status === 'pending' && request.claimed_by === consumer;

/**
 * Says `consumer` is still at its fix requests: their claims count from now (`refreshed_at`; `claimed_at` stays the first
 * time, which `fixed` reads as the fixer run's start). A claim stored before `refreshed_at` existed never expires, so it is
 * left alone here too.
 */
export function refreshFixClaims(home: string, consumer: string): void {
  const stale = (request: FixRequest) =>
    heldBy(request, consumer) &&
    !!request.refreshed_at &&
    Date.now() - Date.parse(request.refreshed_at) > REFRESH_EVERY_MS;
  // look without the lock first: a wait asks every few seconds, and most of the time there is nothing to refresh
  if (!Object.values(readFixes(home)).some(stale)) {
    return;
  }
  const now = new Date().toISOString();
  fixesQueue(home).update((all) => {
    for (const request of Object.values(all).filter(stale)) {
      request.refreshed_at = now;
    }
  });
}
export const readFixes = (home: string): Record<string, FixRequest> => fixesQueue(home).all();
/** Runs `work` under the lock that fixes.json and every story's notes.json are written under. */
export const locked = <T>(home: string, work: () => T): T => withLock(fixesFile(home), work);

export const readNotes = (store: StoryStore, story: string): LocalNote[] =>
  store.readState<LocalNote[]>(story, 'notes.json', []) || [];
export const saveNotes = (store: StoryStore, story: string, notes: LocalNote[]) =>
  store.writeState(story, 'notes.json', notes);

/** Why a note came back from a request, when the session gave no reason. */
const returnedWhy = (request: FixRequest) => {
  if (request.status === 'taken_back') {
    return 'taken back';
  }
  return request.why || (request.status === 'failed' ? 'not fixed' : 'not in this change');
};

const markSent = (note: LocalNote, request: FixRequest): void => {
  if (note.sent?.request !== request.id) {
    note.sent = { request: request.id, to: request.to, at: request.requested_at };
    delete note.returned;
  }
};

const markFixed = (note: LocalNote, request: FixRequest, now: string): void => {
  if (note.fixed?.request !== request.id) {
    delete note.sent;
    note.fixed = {
      request: request.id,
      sha: request.sha as string, // a fix has its sha
      by: request.by ?? null,
      at: request.done_at || now,
    };
    note.done = true;
  }
};

const markReturned = (note: LocalNote, request: FixRequest, now: string): void => {
  if (note.sent || note.returned?.request !== request.id) {
    delete note.sent;
    note.returned = {
      request: request.id,
      sha: request.sha ?? null,
      why: returnedWhy(request),
      at: request.done_at || now,
    };
  }
};

/** Gives the note the marks its latest request says it has. */
function applyRequest(note: LocalNote, request: FixRequest, now: string): void {
  if (request.status === 'pending') {
    markSent(note, request);
  } else if (request.status === 'done' && (request.fixed || []).includes(note.id)) {
    markFixed(note, request, now);
  } else {
    markReturned(note, request, now);
  }
}

/**
 * Brings a story's notes in line with its fix requests (the record), in place: each note takes the marks of the latest
 * request that carries it, and a note sent to a request fixes.json doesn't have goes back to the drafts. True when a note
 * changed.
 */
function alignNotes(notes: LocalNote[], requests: FixRequest[], now: string): boolean {
  const latest = new Map<string, FixRequest>();
  const oldestFirst = [...requests].sort((first, second) =>
    first.requested_at.localeCompare(second.requested_at),
  );
  for (const request of oldestFirst) {
    for (const carried of request.notes) {
      latest.set(carried.id, request);
    }
  }
  let changed = false;
  for (const note of notes) {
    const before = JSON.stringify(note);
    const request = latest.get(note.id);
    if (request) {
      applyRequest(note, request, now);
    } else if (note.sent) {
      note.returned = {
        request: note.sent.request,
        sha: null,
        why: 'lost: its request was never saved',
        at: now,
      };
      delete note.sent;
    }
    changed ||= JSON.stringify(note) !== before;
  }
  return changed;
}

const requestsOf = (home: string, story: string) =>
  Object.values(readFixes(home)).filter((request) => request.story === story);

/** The story's notes in line with fixes.json, saved when they weren't. Call it under the lock. */
export function syncNotes(home: string, store: StoryStore, story: string): LocalNote[] {
  const notes = readNotes(store, story);
  if (alignNotes(notes, requestsOf(home, story), new Date().toISOString())) {
    saveNotes(store, story, notes);
  }
  return notes;
}

/** The story's notes as they should be: read without the lock, and mended under it when they lag fixes.json. */
export function currentNotes(home: string, store: StoryStore, story: string): LocalNote[] {
  const notes = readNotes(store, story);
  const lagging = alignNotes(
    structuredClone(notes),
    requestsOf(home, story),
    new Date().toISOString(),
  );
  return lagging ? locked(home, () => syncNotes(home, store, story)) : notes;
}

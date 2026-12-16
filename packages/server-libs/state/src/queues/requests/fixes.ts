/**
 * Fix before push: the reviewer's notes on a story, collected as drafts, and the fix requests that hand a batch of
 * them to a Claude session to change the code.
 *
 *   <home>/state/<story id>/notes.json         [{id, at, path, side, line, body, done, draft?, chapter?,
 *                                                sent?: {request, to, at}, fixed?: {request, sha, by, at},
 *                                                returned?: {request, sha, why, at}}]
 *   <home>/state/<story id>/fix-settings.json  {auto_send}
 *   <home>/fixes.json                           {<request id>: {id, story, repo, kind, title, url, branch, checkout,
 *                                                notes: [{id, path, side, line, body, chapter, from_draft}], to, requested_at,
 *                                                status, claimed_by, claimed_at, done_at, sha, fixed, why, by, run}}
 *
 * A note is a draft until it's sent: it can be edited or removed. Sent, it's locked until the session reports back
 * (`once-upon fixed`): fixed in <sha>, or returned to the drafts with why. The reviewer can take back a request
 * nobody has reported on, which returns its notes too.
 *
 * fixes.json is the record, and a note's sent, fixed and returned marks follow from it (alignNotes): each change writes
 * the request first, then brings the story's notes in line, so a crash between the two leaves notes a step behind, and
 * the next look mends them. Both files are written under fixes.json's lock (adapters/stores/fs/lock.ts), so the bridge and
 * the CLI can't lose each other's writes.
 *
 * Routing is the questions' rule (conversation.ts), among the waits that take fix requests: a live story listener
 * gets its story's requests, and a repo or catch-all wait leaves them alone while it's live. A wait claims each
 * request it hands over, so no request goes to two sessions.
 */
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { Listener } from '../../records/listeners/listeners.ts';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { fixState } from '@once-upon-a-diff/terms/fix-notes';
import { autoSendOf } from './fix-notes.ts';
import { fixesGoTo, fixListeners } from './fix-send.ts';
import {
  currentNotes,
  fixesQueue,
  readFixes,
  refreshFixClaims,
  type FixRequest,
  type NoteStory,
} from './fix-store.ts';

export { addNote, MAX_NOTE_BODY, setAutoSend, updateNote } from './fix-notes.ts';
export { checkFixReport, reportFix, takeBack } from './fix-reports.ts';
export { sendNotes } from './fix-send.ts';
export {
  fixesFile,
  isFixClaimed,
  readFixes,
  readNotes,
  refreshFixClaims,
  type FixRequest,
  type RequestNote,
} from './fix-store.ts';

const RECENT_REQUESTS = 10;

/** The request as `wait` prints it and the session takes it. */
const handOverEntry = (request: FixRequest) => ({
  type: 'fix_request' as const,
  id: request.id,
  at: request.requested_at,
  story: request.story,
  repo: request.repo,
  kind: request.kind,
  title: request.title,
  url: request.url,
  branch: request.branch,
  checkout: request.checkout,
  notes: request.notes,
});

/**
 * The pending, unclaimed requests `consumer` (waiting with `scope`: {repo}, {story} or neither) should take now,
 * claimed for it, for a story `inReview`. A repo or catch-all wait leaves a story's requests to that story's live listener.
 */
export function fixesToHand(
  home: string,
  consumer: string,
  scope: { repo?: string | null; story?: string | null },
  {
    live = null,
    inReview = () => true,
  }: { live?: Listener[] | null; inReview?: (story: string) => boolean } = {},
) {
  const storyListeners = fixListeners(home, live).filter(
    (listener) => listener.story && listener.consumer !== consumer,
  );
  const mine = (request: FixRequest) => {
    if (!inReview(request.story)) {
      return false; // a claim left behind on an approved story goes back to queued, but is never handed out
    }
    if (scope.story) {
      return request.story === scope.story;
    }
    const inRepo = !scope.repo || (!!request.repo && sameRepo(request.repo, scope.repo));
    return inRepo && !storyListeners.some((listener) => listener.story === request.story);
  };
  refreshFixClaims(home, consumer); // a wait still running is the session's sign of life
  return fixesQueue(home).take(consumer, mine).map(handOverEntry);
}

/** The story's fix-before-push state as the panel shows it: its notes, Auto-send, who'd get a send, and its requests. */
export function fixesView(
  home: string,
  store: StoryStore,
  story: NoteStory,
  live: Listener[] | null = null,
) {
  const requests = Object.values(readFixes(home))
    .filter((request) => request.story === story.id)
    .sort((first, second) => String(second.requested_at).localeCompare(first.requested_at))
    .slice(0, RECENT_REQUESTS)
    .map((request) => ({
      id: request.id,
      status: request.status,
      to: request.to,
      claimed_by: request.claimed_by || null,
      requested_at: request.requested_at,
      done_at: request.done_at || null,
      sha: request.sha || null,
      why: request.why || null,
      notes: request.notes.map((note) => note.id),
    }));
  return {
    notes: currentNotes(home, store, story.id).map((note) => ({ ...note, state: fixState(note) })),
    auto_send: autoSendOf(store, story.id),
    to: fixesGoTo(home, { repo: story.ref.repo, story: story.id }, live),
    requests,
  };
}

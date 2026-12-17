/** fixes.json is the record: each change writes the request first, then aligns the notes (alignNotes), so a crash leaves notes a step behind and the next look mends them. */
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { Listener } from '../../../records/listeners/listeners.ts';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { fixState } from '@once-upon-a-diff/terms/fix-notes';
import { autoSendOf } from './notes.ts';
import { fixesGoTo, fixListeners } from './fix-send.ts';
import {
  currentNotes,
  fixesQueue,
  readFixes,
  refreshFixClaims,
  type FixRequest,
  type NoteStory,
} from './store.ts';

export { addNote, MAX_NOTE_BODY, setAutoSend, updateNote } from './notes.ts';
export { checkFixReport, reportFix, takeBack } from './reports.ts';
export { sendNotes } from './fix-send.ts';
export {
  fixesFile,
  isFixClaimed,
  readFixes,
  readNotes,
  refreshFixClaims,
  type FixRequest,
  type RequestNote,
} from './store.ts';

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

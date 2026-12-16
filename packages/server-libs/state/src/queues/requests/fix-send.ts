/** Handing a story's draft notes to a session as a fix request. */
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { answeringOf, listeners, type Listener } from '../../records/listeners/listeners.ts';
import type { FixRequest } from '@once-upon-a-diff/contracts/files/schemas';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { requireWorktree } from '@once-upon-a-diff/stories/git-dir';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { fixState } from '@once-upon-a-diff/terms/fix-notes';
import type { Inbox } from './inbox.ts';
import { failure, fixesQueue, locked, syncNotes, type NoteStory } from './fix-store.ts';

/** The live listeners that take fix requests (a wait with fix_request in its --type). */
export const fixListeners = (home: string, live: Listener[] | null) =>
  (live || listeners(home)).filter((listener) => listener.live && listener.fixes);

/** Which session a story's fix requests go to now: {consumer, scope} or null, by the questions' rule. */
export const fixesGoTo = (
  home: string,
  { repo = null, story = null }: { repo?: string | null; story?: string | null } = {},
  live: Listener[] | null = null,
) => answeringOf(fixListeners(home, live), { repo, story });

/** What a request says about where the work is, for the session: the PR's branch, or the local checkout. */
function whereOf(id: string, meta: StoryMeta): { branch: string | null; checkout: string | null } {
  if (meta.kind === 'local') {
    // a fix works in the branch's worktree: with it gone the request is refused, never pointed at the main checkout
    return { branch: meta.branch || null, checkout: requireWorktree(id, meta) };
  }
  return { branch: meta.head_ref || null, checkout: null };
}

/**
 * Hands the story's draft notes (all of them, or the ids given) to a session as one fix request.
 * story: {id, meta, ref}. Returns the request.
 */
export function sendNotes(
  home: string,
  store: StoryStore,
  story: NoteStory,
  {
    ids = null,
    inbox = null,
    live = null,
  }: { ids?: string[] | null; inbox?: Inbox | null; live?: Listener[] | null } = {},
): FixRequest {
  const goTo = fixesGoTo(home, { repo: story.ref.repo, story: story.id }, live);
  const request = locked(home, () => {
    const chosen = syncNotes(home, store, story.id).filter(
      (note) => fixState(note) === 'draft' && (!ids || ids.includes(note.id)),
    );
    if (!chosen.length) {
      throw failure(400, 'no notes to send: every note is already sent or fixed');
    }
    const made: FixRequest = {
      id: newId('f'),
      story: story.id,
      repo: story.ref.repo || null,
      kind: story.meta.kind,
      title: story.ref.title || null,
      url: story.meta.url || null,
      ...whereOf(story.id, story.meta),
      notes: chosen.map((note) => ({
        id: note.id,
        path: note.path,
        side: note.side,
        line: note.line,
        body: note.body,
        chapter: note.chapter ?? null,
        from_draft: !!note.draft,
      })),
      to: goTo ? goTo.consumer : null,
      requested_at: new Date().toISOString(),
      status: 'pending',
    };
    fixesQueue(home).update((all) => {
      all[made.id] = made;
    });
    syncNotes(home, store, story.id);
    return made;
  });
  if (inbox) {
    inbox.append({
      type: 'fix',
      action: 'sent',
      ...story.ref,
      request: request.id,
      notes: request.notes.map((note) => note.id),
      to: request.to,
    });
  }
  return request;
}

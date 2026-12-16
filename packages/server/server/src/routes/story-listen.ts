import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { ServedStory } from '@once-upon-a-diff/stories/types';
import type { Call } from '../types.ts';

/** The story's repo for the repo's listener, or a 400 when its meta names none. */
function listenRepo(story: ServedStory): string {
  if (!story.ref.repo) {
    throw new HttpError(400, 'this story has no repo, so no session can be found for it');
  }
  return story.ref.repo;
}

/** GET: the idle sessions Start listening may type into for the story (the board's rule, board/src/sessions/listening.ts). */
export async function listenSessions({ app, send }: Call, story: ServedStory) {
  return send(200, await app.board.storyListenSessions(story.id));
}

/**
 * POST {session, scope?}: types the listen line into that session's tab, as the board's Start listening does: the repo's
 * (scope 'repo', the default) or this story's own (scope 'story'). The line is made here; the body has no text.
 * POST .../listen/queue queues it for the next session in the checkout instead (listenQueue).
 */
export async function listen(call: Call, story: ServedStory) {
  if (story.sub === 'queue') {
    return listenQueue(call, story);
  }
  const { app, body: raw, send } = call;
  const { session, scope } = parseBody('listen', raw);
  const typed =
    scope === 'story'
      ? await app.board.type('listen', session, null, story.id)
      : await app.board.type('listen', session, listenRepo(story), null);
  return send(200, { ok: true, typed });
}

/** POST {scope?}: queue Start listening for the story's repo (scope 'repo', the default) or for the story, for the hook to claim. */
function listenQueue({ app, body: raw, send }: Call, story: ServedStory) {
  const { scope } = parseBody('listenQueue', raw);
  return send(
    200,
    scope === 'story'
      ? app.board.queueListen(null, story.id)
      : app.board.queueListen(listenRepo(story), null),
  );
}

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

/** The line is made here; the body carries no text. */
export async function listen({ app, body: raw, send }: Call, story: ServedStory) {
  const { session, scope } = parseBody('listen', raw);
  const typed =
    scope === 'story'
      ? await app.board.type('listen', session, null, story.id)
      : await app.board.type('listen', session, listenRepo(story), null);
  return send(200, { ok: true, typed });
}

import path from 'node:path';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { publicOriginOf } from '@once-upon-a-diff/state/records/page-links/address';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import { isListedLocalStory } from '@once-upon-a-diff/core/features/review/story-lists';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import type { PrDraft } from '@once-upon-a-diff/contracts/types';
import type { ApiRoute, Call } from '../types.ts';
import {
  addBacklog,
  dropBacklog,
  editBacklog,
  holdBacklog,
  moveBacklog,
  somedayBacklog,
} from './board-backlog.ts';
import { recordFixOf, review } from './board-cards.ts';

async function data({ app, send }: Call) {
  const { data: snapshot, staleForMs: age, refreshError } = await app.board.poll();
  const timing = app.board.buildTiming();
  const extra = timing
    ? {
        'Server-Timing': `build;dur=${timing.ms}, load;desc="${timing.load.toFixed(2)}"${
          age ? `, age;dur=${Math.round(age)}` : ''
        }${refreshError ? ', refresh;desc="failed"' : ''}`,
      }
    : undefined;
  return send(200, snapshot, undefined, extra);
}

/** The address the page was opened on, when it is a name from allowed_hosts, so the other page opens there too (and has its own cookie). */
function originOf({ app, req }: Call): string | undefined {
  const host = String(req.headers.host || '').toLowerCase();
  return readSettings(app.home).allowedHosts.includes(host) ? `https://${host}` : undefined;
}

/** The extension calls on 127.0.0.1, so it asks `?public=1` for the proxy's address when that name reaches this machine. */
async function boardLink(call: Call) {
  const origin = call.url.searchParams.get('public')
    ? await publicOriginOf(call.app.home)
    : originOf(call);
  return call.send(200, { url: call.app.links.board(origin) });
}

async function focus({ app, body, send }: Call) {
  await app.sessions.focus(parseBody('boardFocus', body).session);
  return send(200, { ok: true });
}

/** POST {kind: 'build' | 'listen', session, repo? | story?}: type Build story's or Start listening's line into the session's tab. */
async function type({ app, body: raw, send }: Call) {
  const { kind, session, repo, story, card } = parseBody('boardType', raw);
  const typed = await app.sessions.type(kind, session, repo || null, story || null, card || null);
  return send(200, { ok: true, typed });
}

/** GET ?repo= or ?story=: the idle sessions Start listening may type into for the repo (a story's: its own repo). */
async function listenSessions({ app, url, send }: Call) {
  const storyId = url.searchParams.get('story');
  const repo = url.searchParams.get('repo');
  if (storyId) {
    // a story with a repo, or a local one with a checkout to find sessions in; else the repo asked for, if any
    const found = await app.sessions.storyListenSessions(storyId).catch((err: unknown) => {
      if (err instanceof BoardError && err.status === 400 && repo) {
        return null;
      }
      throw err;
    });
    if (found) {
      return send(200, found);
    }
  }
  if (!repo || !REPO_RE.test(repo)) {
    throw new HttpError(400, 'a repo (owner/name), or a story that has one, is needed');
  }
  return send(200, await app.sessions.listenOffer(repo));
}

/** POST {repo} or {story}: queue Start listening for the next session in that checkout (the hook claims it). */
function listenQueue({ app, body, send }: Call) {
  const { repo, story } = parseBody('boardListenQueue', body);
  return send(200, app.sessions.queueListen(repo || null, story || null));
}

/** POST {story}: the page link of a local story on a card, which has no URL of its own like a PR story's. */
function openStory({ app, body, send }: Call) {
  const id = parseBody('boardOpenStory', body).story;
  if (!isListedLocalStory(app.stories, id)) {
    throw new HttpError(404, 'no local story with that id');
  }
  return send(200, { url: app.links.story(id) });
}

/** GET ?story=: a local story's saved PR title and body (null when none), for the board's PR text. Reads only. */
function prDraft({ app, url, send }: Call) {
  const id = url.searchParams.get('story') ?? '';
  if (!isListedLocalStory(app.stories, id)) {
    throw new HttpError(404, 'no local story with that id');
  }
  return send(200, { draft: app.stories.readState<PrDraft | null>(id, PR_DRAFT_FILE, null) });
}

/** POST {paused}: pause (true) or resume (false) voice. */
async function voicePause({ app, body: raw, send }: Call) {
  const { paused } = parseBody('boardVoicePause', raw);
  await app.board.setVoicePaused(paused);
  return send(200, { ok: true, paused });
}

/** GET ?session=: the voice session's lines as of now, with their status (the panel's 1 s poll; no board build). */
async function voiceLines({ app, url, send }: Call) {
  const lines = await app.board.voiceLinesNow(url.searchParams.get('session') ?? '');
  return send(200, { lines });
}

/** POST {session?}: Start voice in that session, or the last voice session. */
async function voiceStart({ app, body: raw, send }: Call) {
  const { session } = parseBody('boardVoiceStart', raw);
  return send(200, { ok: true, ...(await app.board.startVoice(session)) });
}

/** POST: Stop voice. */
async function voiceStop({ app, send }: Call) {
  return send(200, { ok: true, ...(await app.board.stopVoice()) });
}

/** POST {path, ack?}: Clean up a worktree the board lists. Everything but the path is the bridge's own look at it. */
async function cleanWorktree({ app, body: raw, send }: Call) {
  // ack: what the confirm said ("superseded", "ignored-files"); ignored: the file names it showed
  const { path: dir, ack, ignored } = parseBody('boardWorktreeClean', raw);
  if (!path.isAbsolute(dir)) {
    throw new HttpError(400, 'the worktree path is needed');
  }
  const result = await app.board.cleanWorktree(dir, ack, ignored);
  return send(200, { ok: true, ...result });
}

/** POST {sid, name}: Finish a finished agent's card (the bridge looks the agent up in the registry itself). */
function finishAgent({ app, body, send }: Call) {
  const { sid, name } = parseBody('boardAgentFinish', body);
  return send(200, { ok: true, ...app.board.finishAgent(sid, name) });
}

/** POST {repo}: end the repo's listener (its `wait` returns "Stopped listening"). */
function stopListening({ app, body, send }: Call) {
  app.board.stopListening(parseBody('boardStopListening', body).repo);
  return send(200, { ok: true });
}

export const boardRoutes: ApiRoute[] = [
  { route: ROUTES.boardType, handle: type },
  { route: ROUTES.boardListenSessions, handle: listenSessions },
  { route: ROUTES.boardListenQueue, handle: listenQueue },
  { route: ROUTES.boardVoicePause, handle: voicePause },
  { route: ROUTES.boardVoiceLines, handle: voiceLines },
  { route: ROUTES.boardVoiceStart, handle: voiceStart },
  { route: ROUTES.boardVoiceStop, handle: voiceStop },
  { route: ROUTES.boardStopListening, handle: stopListening },
  { route: ROUTES.boardAgentFinish, handle: finishAgent },
  { route: ROUTES.boardFocus, handle: focus },
  { route: ROUTES.boardOpenStory, handle: openStory },
  { route: ROUTES.boardPrDraft, handle: prDraft },
  { route: ROUTES.boardReview, handle: review },
  { route: ROUTES.boardRecordFix, handle: recordFixOf },
  { route: ROUTES.boardBacklogMove, handle: moveBacklog },
  { route: ROUTES.boardBacklogEdit, handle: editBacklog },
  { route: ROUTES.boardBacklogSomeday, handle: somedayBacklog },
  { route: ROUTES.boardBacklogHold, handle: holdBacklog },
  { route: ROUTES.boardBacklogDrop, handle: dropBacklog },
  { route: ROUTES.boardWorktreeClean, handle: cleanWorktree },
  { route: ROUTES.boardBacklogAdd, handle: addBacklog },
  { route: ROUTES.board, handle: data },
  { route: ROUTES.boardLink, handle: boardLink },
];

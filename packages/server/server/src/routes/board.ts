/*
 * The agent board (board/src/index.ts): the live Claude Code sessions and the registered background agents.
 *
 *   GET /api/board              the lanes and their cards; the Server-Timing header gives the last build's ms and the load
 *   GET /api/board/link         the board page's link, with the board's key. Only the bridge's token (the extension, the CLI) gets it
 *   POST /api/board/type        {kind: build|listen, session, repo? | story?}: type Build story's or Start listening's line (a
 *                               story's own listener with story) into the session's iTerm tab, when the session is at its prompt
 *   GET /api/board/listen-sessions?repo= | ?story=  the idle sessions Start listening may type into for that repo (or the
 *                               story's repo): the panel's Start listening button asks this, then POSTs /type
 *   GET  /api/board/voice/lines?session=ID: the voice session's lines as of now (id, status), for the panel's 1 s poll; no board build
 *   POST /api/board/voice/start {session?}: Start voice: Larmor's voice_ctl types /larmor into that session's tab (the last voice
 *                               session when none is given) and waits for voice to come on. 409 with Larmor's reason when it
 *                               refuses (voice already on, engine not ready, the session busy or gone). Takes up to about 30 s
 *   POST /api/board/voice/stop  Stop voice, through voice_ctl (the menu bar's Stop voice). Takes up to about 3 s
 *   POST /api/board/voice/pause {paused: boolean}: pause or resume voice through voice_ctl, as Larmor's
 *                               menu bar does (the page only asks). 409 with Larmor's reason to pause when voice is off
 *   POST /api/board/stop-listening  {repo}: end the repo's listener
 *   POST /api/board/focus       {session}: bring that session's iTerm tab to the front (the tab is found server-side)
 *   POST /api/board/open-story  {story}: a local story's page link (a card's Open story), with that story's full key
 *   GET /api/board/pr-draft?story=  {draft}: a local story's saved PR title and body (null when none), for a card's PR text
 *   POST /api/board/review      {card}: Review on a card with a branch and no story: a storyless review (a by-folder local
 *                               story over the branch's own commits) made in the branch's checkout, and its page link with
 *                               its full key. The branch and folder are the card's as the bridge built it, never the body's
 *   POST /api/board/record-fix  {card}: Record as fix on a card labelled "changed outside a run" (its `outside`): the tip as a done
 *                               fixer run on the branch's card, carrying an approval where it can. The tip, branch and checkout are
 *                               the card's as the bridge built it, never the body's. 409 for a card that is not outside any run
 *   POST /api/board/backlog     {title, note?, repo?}: add a backlog item (the Backlog column's Add)
 *   POST /api/board/backlog/move {id, before | edge}: reorder (before another item's id, or edge top or bottom)
 *   POST /api/board/backlog/edit {id, title?, note?, repo?}: change an open item (a field left out stays; '' clears a note or repo)
 *   POST /api/board/backlog/hold {id, on, reason?}: put an open or started card on hold (with a reason), or release it
 *   POST /api/board/backlog/someday {id, on}: put an open card in the Someday section, or back in the main list in its old place
 *   POST /api/board/backlog/drop {id}: drop one. Start is the CLI's (`once-upon backlog start`), not the page's
 *   POST /api/board/agent/finish {sid, name}: Finish on a finished agent's card in Waiting: the card leaves the board now and
 *                               returns only if the agent does something more. The agent is looked up in the registry; a
 *                               waiting one is finished there (and gets its `[done]` ledger line). 409 for one still working or parked on your story review
 *   POST /api/board/worktree/clean {path, ack?, ignored?}: Clean up a worktree (board/src/worktrees/worktree-clean.ts): `git worktree remove` without
 *                               --force, and `git branch -d` for a branch merged into the default branch (never an everfi-frontend one).
 *                               The bridge re-checks the worktree itself and refuses (409) anything dirty, in use, locked, new,
 *                               a detached HEAD no branch reaches, ignored files not confirmed, or unpushed commits not in the main line; ack "superseded" and "ignored-files" (with ignored, the names) are the page saying its confirm named those
 *
 * The board page's key reaches the board (it types into sessions). Only the bridge's token is handed the board's key.
 */
import path from 'node:path';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { publicOriginOf } from '@once-upon-a-diff/state/records/page-links/address';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import { isListedLocalStory } from '@once-upon-a-diff/core/features/review/story-lists';
import { reviewBranch } from '@once-upon-a-diff/stories/local-story';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { recordFix } from '@once-upon-a-diff/core/features/runs/service';
import { carryApproval } from '@once-upon-a-diff/core/features/review/carry-approval';
import { cardForTold, recordStoryCard } from '@once-upon-a-diff/core/features/cards/story-card';
import type { MoveTo } from '@once-upon-a-diff/state/queues/backlog/index';
import type { PrDraft } from '@once-upon-a-diff/contracts/types';
import type { ApiRoute, Call } from '../types.ts';

/**
 * The snapshot, with how long its build took, the machine's load and (only when it answered from the last build while a new one runs)
 * how old it is, in a Server-Timing header (the board page's timing line reads it), and `refresh;desc="failed"` when that build failed.
 */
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

/**
 * The board page's link. A page asks on the address it is on (originOf); the extension, which calls the bridge on
 * 127.0.0.1, asks for `?public=1` and gets the proxy's address when that name reaches this machine.
 */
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

/** POST {card}: Review, a storyless review of the card's branch, and its page link. The card shows no story, so the new one takes its slot. */
async function review({ app, body, send }: Call) {
  const id = parseBody('boardReview', body).card;
  const card = (await app.board.snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((one) => one.id === id);
  if (!card) {
    throw new HttpError(404, 'no card with that id');
  }
  if (!card.review) {
    throw new HttpError(409, 'that card has no branch to review without a story');
  }
  let made: { id: string };
  try {
    made = reviewBranch({ home: app.home, ...card.review });
    const told = {
      id: made.id,
      title: card.title,
      repo: card.repo ?? null,
      branch: card.review.branch,
    };
    const named = cardForTold(app.home, told, {});
    if (named) {
      recordStoryCard(app.home, { story: made.id, card: named, takeSlot: true });
    }
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
  app.board.refresh(); // a click: the page's next poll waits for the build with the card's story
  return send(200, { url: app.links.story(made.id), story: made.id });
}

/** The session id a fix recorded from the board is filed under: the board is no Claude session. */
const BOARD_SID = '00000000';

/** POST {card}: Record as fix, the tip of a branch that moved outside every run as a done fixer run on its card. */
async function recordFixOf({ app, body, send }: Call) {
  const id = parseBody('boardRecordFix', body).card;
  const card = (await app.board.snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((one) => one.id === id);
  if (!card) {
    throw new HttpError(404, 'no card with that id');
  }
  if (!card.outside) {
    throw new HttpError(409, 'that card has no change outside a run to record');
  }
  const { sha, branch, repo, path: checkout } = card.outside;
  let found: Awaited<ReturnType<typeof recordFix>>;
  try {
    found = await recordFix(app.home, {
      repo,
      branch,
      sha,
      checkout,
      task: `recorded from the board: ${branch} changed outside a run`,
      sid: BOARD_SID,
      by: 'board',
    });
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
  if (found.finished) {
    carryApproval(app.home, found.finished);
  }
  app.board.refresh(); // a click: the page's next poll waits for the build without "changed outside a run"
  return send(200, { ok: true, run: found.run, covered: found.covered });
}

/** An error from the backlog's checks (a bad repo, a missing title, an unknown item) is the caller's: 400. */
function asBadRequest<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

/** POST {title, note?, repo?}: a new backlog item, by "board". */
function addBacklog({ app, body: raw, send }: Call) {
  const { title, note, repo } = parseBody('boardBacklogAdd', raw);
  const item = asBadRequest(() =>
    app.board.addBacklog({ title, note: note || null, repo: repo || null, by: 'board' }),
  );
  return send(200, { ok: true, id: item.id });
}

/** POST {id, before | edge}: put a backlog item before another, or at the top or bottom. */
function moveBacklog({ app, body: raw, send }: Call) {
  const { id, before, edge } = parseBody('boardBacklogMove', raw);
  const where: MoveTo = before ? { before } : { edge: edge === 'top' ? 'top' : 'bottom' };
  asBadRequest(() => app.board.moveBacklog(id, where, 'board'));
  return send(200, { ok: true });
}

/** POST {id, title?, note?, repo?}: change an open backlog item's title, note or repo (only what is sent changes). */
function editBacklog({ app, body: raw, send }: Call) {
  const { id, title, note, repo } = parseBody('boardBacklogEdit', raw);
  // a repo typed in the form is saved, and the page is told when it looks wrong (asked before the edit: the edit would make it a card's)
  const warning = repo ? app.board.typedRepoNote(repo) : null;
  asBadRequest(() =>
    app.board.editBacklog(id, { title, note: note ?? undefined, repo: repo ?? undefined }, 'board'),
  );
  return send(200, { ok: true, ...(warning ? { warnings: [warning] } : {}) });
}

/** POST {id, on, reason?}: a card on hold (or released). The store refuses a closed card, as `backlog hold` does. */
function holdBacklog({ app, body: raw, send }: Call) {
  const { id, on, reason } = parseBody('boardBacklogHold', raw);
  asBadRequest(() => app.board.holdBacklog(id, on, reason || null, 'board'));
  return send(200, { ok: true });
}

/** POST {id, on}: a card to the Someday section (or back). The ledger says whether an agent is working it (the store refuses then). */
function somedayBacklog({ app, body: raw, send }: Call) {
  const { id, on } = parseBody('boardBacklogSomeday', raw);
  asBadRequest(() => app.board.somedayBacklog(id, on, 'board'));
  return send(200, { ok: true });
}

/** POST {id}: drop a backlog item. The line stays in the file. */
function dropBacklog({ app, body, send }: Call) {
  const { id } = parseBody('boardBacklogDrop', body);
  asBadRequest(() => app.board.dropBacklog(id, 'board'));
  return send(200, { ok: true });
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

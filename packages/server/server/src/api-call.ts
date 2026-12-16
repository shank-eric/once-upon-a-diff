import { type IncomingMessage } from 'node:http';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { HttpError, decodeId, sameToken, readBody } from './request.ts';
import { COOKIE_NAMES, cookiesOf } from './session-cookie.ts';
import { boardKeyMay } from '@once-upon-a-diff/contracts/routes';
import {
  PAGE_KEY_PREFIX,
  boardKey,
  pageKey,
  viewKey,
  viewKeyMay,
} from '@once-upon-a-diff/state/records/page-links/page-key';
import { type AnyRoute } from '@once-upon-a-diff/contracts/routes';
import { UNMATCHED, type Surface } from '@once-upon-a-diff/usage/counters';
import type { App, Body, Call, Send } from './types.ts';
import { API_ROUTES, NOT_COUNTED, ROUTE_KEY, STORY_PATH, STORY_ROUTES } from './route-table.ts';

/** What an API call needs from the bridge: the stores and counters, the token, and the host and extension checks. */
export interface ApiDeps {
  app: App;
  token: string;
  stories: StoryStore;
  allowedHostOf: (req: IncomingMessage) => string | null;
  seeExtension: (origin: string) => void;
}

interface KeyScope {
  scope: string | null;
  readOnly: boolean;
  pageScope: 'board' | null;
}

function keyOf(deps: ApiDeps, req: IncomingMessage): { auth: string; viaCookie: boolean } {
  const auth = String(
    String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
      req.headers['x-once-upon-token'] ||
      '',
  );
  if (auth || !deps.allowedHostOf(req)) {
    return { auth, viaCookie: false };
  }
  const cookieKey = cookiesOf(req)[COOKIE_NAMES.board] || '';
  return { auth: cookieKey, viaCookie: !!cookieKey };
}

function isAnyStoryKey(deps: ApiDeps, auth: string): boolean {
  return deps.stories
    .dirs()
    .some(
      (known) =>
        sameToken(auth, pageKey(deps.token, known.id)) ||
        sameToken(auth, viewKey(deps.token, known.id)),
    );
}

function storyScopeOf(deps: ApiDeps, auth: string, pathname: string): KeyScope {
  if (!auth.startsWith(PAGE_KEY_PREFIX)) {
    throw new HttpError(401, 'missing or wrong token');
  }
  const storyMatch = STORY_PATH.exec(pathname);
  const id = storyMatch ? decodeId(storyMatch[1]) : null;
  if (!id) {
    throw new HttpError(403, "this page's key works only for its own story");
  }
  if (sameToken(auth, pageKey(deps.token, id))) {
    return { scope: id, readOnly: false, pageScope: null };
  }
  if (sameToken(auth, viewKey(deps.token, id))) {
    return { scope: id, readOnly: true, pageScope: null };
  }
  if (isAnyStoryKey(deps, auth)) {
    // a good key on another story stays a 403
    throw new HttpError(403, "this page's key works only for its own story");
  }
  // on a story's route, a page key that is no story's key (a stale one, from before the token changed, or a typo) is a
  // wrong key: 401 makes a page forget the key it saved
  throw new HttpError(401, 'missing or wrong token');
}

function keyScopeOf(deps: ApiDeps, auth: string, pathname: string): KeyScope {
  if (auth.startsWith(PAGE_KEY_PREFIX) && sameToken(auth, boardKey(deps.token))) {
    return { scope: null, readOnly: false, pageScope: 'board' };
  }
  if (sameToken(auth, deps.token)) {
    return { scope: null, readOnly: false, pageScope: null };
  }
  return storyScopeOf(deps, auth, pathname);
}

async function bodyOf(req: IncomingMessage): Promise<Body> {
  if (req.method === 'POST') {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      throw new HttpError(415, 'send application/json');
    }
    return await readBody(req);
  }
  if (req.method !== 'GET') {
    throw new HttpError(405, 'GET or POST only');
  }
  return {};
}

/**
 * The token, then the body: GET, or POST with JSON. Returns the body and the call's scope: null with the bridge's
 * token, or the one story a local page's key is for (`readOnly` when that is the story's read-only key). `pageScope` is the agent board's page
 * key: no story, and only the routes that allow it.
 */
async function checkApiCall(
  deps: ApiDeps,
  req: IncomingMessage,
  pathname: string,
  origin: string | undefined,
): Promise<KeyScope & { body: Body }> {
  const { auth, viaCookie } = keyOf(deps, req);
  const keyScope = keyScopeOf(deps, auth, pathname);
  if (origin && origin.startsWith('chrome-extension://')) {
    deps.seeExtension(origin);
  }
  // a cookie rides along on any request to the host, so a write it authenticates has to say where it came from
  if (viaCookie && req.method === 'POST' && !origin) {
    throw new HttpError(403, 'a write needs an Origin');
  }
  return { body: await bodyOf(req), ...keyScope };
}

/** Who made a call that got past the key check, for the usage counts. */
function surfaceOf(
  origin: string | undefined,
  scope: string | null,
  pageScope: 'board' | null,
  readOnly: boolean,
): Surface {
  if (pageScope) {
    return 'board';
  }
  if (scope) {
    return readOnly ? 'local-view' : 'local';
  }
  return origin?.startsWith('chrome-extension://') ? 'extension' : 'token';
}

/** Counts a call that got past the key check, under its route's key (`unmatched` when it has none, never its path). */
function countCall(app: App, route: AnyRoute | null, surface: Surface) {
  if (route && NOT_COUNTED.has(route)) {
    return;
  }
  app.usage.route(route ? (ROUTE_KEY.get(route) ?? UNMATCHED) : UNMATCHED, surface);
}

function refuseOutsideKey(call: Call, kind: string, what: string, scope: string | null) {
  // a page key never reaches GitHub's API (Add to my review)
  if (scope && (kind !== 'local' || (what === 'drafts' && call.body.action === 'review'))) {
    throw new HttpError(403, "this page's key can't do that");
  }
  // the read-only key reaches only what page-key.ts lists (it reads, asks, marks viewed, takes and sends Fix before
  // push notes, and may look where the branch's PR stands), and nothing a later route adds until it is listed there
  if (call.readOnly && !viewKeyMay(what, call.req.method as string)) {
    throw new HttpError(
      403,
      'this link is read-only: open the story from the board or `once-upon page` to do that',
    );
  }
}

/** A /api/stories/<id>/... call: the story, then the route for its `what`. */
function storyCall(deps: ApiDeps, call: Call, match: RegExpExecArray, scope: string | null) {
  const { app, stories } = deps;
  const id = decodeId(match[1]);
  const dir = stories.dirOf(id);
  if (!dir) {
    throw new HttpError(404, 'no story with that id');
  }
  const meta = readMeta(dir);
  const what = match[2] || '';
  refuseOutsideKey(call, meta.kind, what, scope);
  // ref: what inbox entries say about the story, with the repo for `wait --repo`
  const ref = { story: id, kind: meta.kind, title: meta.title, repo: storyRepo(meta) };
  const story = { id, dir, meta, ref, sub: match[3] };
  const route = STORY_ROUTES.find(
    (candidate) => candidate.route.what === what && candidate.route.method === call.req.method,
  );
  countCall(app, route?.route ?? null, call.surface);
  if (!route) {
    throw new HttpError(404, 'not found', 'no_route');
  }
  return route.handle(call, story);
}

/** A /api/ call: the bridge-wide route for its path, else the story's. */
export async function apiCall(
  deps: ApiDeps,
  req: IncomingMessage,
  url: URL,
  send: Send,
): Promise<unknown> {
  const { app } = deps;
  const pathname = url.pathname;
  const { body, scope, pageScope, readOnly } = await checkApiCall(
    deps,
    req,
    pathname,
    req.headers.origin,
  );
  const surface = surfaceOf(req.headers.origin, scope, pageScope, readOnly);
  const call: Call = { app, req, url, body, send, pageScope, readOnly, surface };
  // a page key never reaches the bridge-wide routes, even one whose path looks like a story's
  const route =
    !scope &&
    API_ROUTES.find(
      (candidate) =>
        candidate.route.path === pathname &&
        candidate.route.method === req.method &&
        (!pageScope || boardKeyMay(candidate.route)),
    );
  if (route) {
    countCall(app, route.route, surface);
    return await route.handle(call);
  }
  if (pageScope) {
    throw new HttpError(
      403,
      `the ${pageScope} page's key works only for the ${pageScope}'s routes`,
    );
  }
  const storyMatch = STORY_PATH.exec(pathname);
  if (!storyMatch) {
    countCall(app, null, surface);
    throw new HttpError(404, 'not found', 'no_route');
  }
  return await storyCall(deps, call, storyMatch, scope);
}

/** The key rides in the link's #fragment, which the browser never sends, so GET /local/<id>/ hands out nothing (ADR-02). */
import { createHmac } from 'node:crypto';

/** What every page key starts with, so the bridge can tell a wrong key from a wrong token. */
export const PAGE_KEY_PREFIX = 'page.';

/** The page key for one story: an HMAC of its id under the bridge's token. */
export const pageKey = (token: string, story: string): string =>
  PAGE_KEY_PREFIX + createHmac('sha256', token).update(`local-page:${story}`).digest('base64url');

export const viewKey = (token: string, story: string): string =>
  PAGE_KEY_PREFIX + createHmac('sha256', token).update(`local-view:${story}`).digest('base64url');

/** A list of what is allowed, so a route added later is refused to read-only links until someone adds it here. */
const VIEW_KEY_MAY: Record<string, readonly string[]> = {
  '': ['GET'],
  version: ['GET'],
  pulse: ['GET'],
  freshness: ['GET'],
  status: ['GET'],
  working: ['GET'],
  prefs: ['GET', 'POST'],
  ui: ['GET', 'POST'],
  seen: ['POST'],
  position: ['POST'],
  read: ['GET', 'POST'],
  since: ['GET'],
  drafts: ['GET', 'POST'],
  questions: ['GET', 'POST'],
  viewed: ['POST'],
  lines: ['POST'],
  shots: ['GET'],
  notes: ['POST'],
  fixes: ['GET', 'POST'],
  rebuild: ['POST'],
  update: ['POST'],
  pr: ['GET'],
  usage: ['POST'],
};

/** Whether the read-only key may make this call on its story (`what` is the route's, '' for the story itself). */
export const viewKeyMay = (what: string, method: string): boolean =>
  Object.hasOwn(VIEW_KEY_MAY, what) && VIEW_KEY_MAY[what].includes(method);

export const boardKey = (token: string): string =>
  PAGE_KEY_PREFIX + createHmac('sha256', token).update('board-page').digest('base64url');

/** The agent board page's link, with its key in the fragment. */
export const boardPageUrl = (
  port: number,
  token: string,
  origin = `http://127.0.0.1:${port}`,
): string => `${origin}/board/#key=${boardKey(token)}`;

/** The local page's link, with its key in the fragment: the full key, or the read-only one when `readOnly`. */
export const localPageUrl = (
  port: number,
  story: string,
  token: string,
  readOnly = false,
): string =>
  `http://127.0.0.1:${port}/local/${encodeURIComponent(story)}/#key=${(readOnly ? viewKey : pageKey)(token, story)}`;

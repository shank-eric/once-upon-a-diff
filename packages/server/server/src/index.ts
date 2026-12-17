/**
 * The bridge: a small HTTP server on 127.0.0.1 that serves stories to the
 * extension and the local page, and writes what the panel sends (questions,
 * position, viewed files, notes, fix requests) to the inbox and the story's state folder.
 *
 * Guard rails:
 *   - binds 127.0.0.1 only, and answers only when the Host header is
 *     127.0.0.1:<port> or localhost:<port> (no DNS rebinding), and only to a client that is this machine: a
 *     forwarding header (X-Forwarded-For, Forwarded, X-Real-IP) naming a non-loopback address is a 403 (./client-address.ts)
 *   - every /api call needs the token (Authorization: Bearer <token>), or for a local page's own story only,
 *     that story's page key (./page-key.ts), which can't reach other stories, bridge-wide routes or GitHub's
 *     API. Its one way out to GitHub is Create pull request's `git push` of the story's branch, which the page
 *     sends only from the reviewer's click in its confirm box (routes/pull-request.ts). A story also has a read-only
 *     key that reaches only an allowlist of routes (viewKeyMay in ./page-key.ts), so
 *     it can't push at all, and a route added later is refused to it until it is listed
 *   - the agent board page's key (./page-key.ts) reaches only the routes that allow it (routes/board.ts)
 *   - writes must be application/json, and a request with an Origin must come
 *     from this extension (its fixed ID, or one in extension_ids) or from the bridge's own pages
 *   - no CORS headers, so other web pages can't read anything it says
 *
 * The routes live in ./routes/, one file per area. Each gets `app` (the
 * stores and settings below) and answers with `send`.
 */
import http from 'node:http';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { Board } from '@once-upon-a-diff/board/index';
import type { UsageCounters } from '@once-upon-a-diff/usage/counters';
import type { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import { warmRepos } from '@once-upon-a-diff/foundation/repos';
import { answerError, senderFor } from './respond.ts';
import { hostChecks } from './host-checks.ts';
import { sessionRoutes } from './session-routes.ts';
import { pageServer } from './serve-page.ts';
import { extensionSeer } from './extension-seen.ts';
import { apiCall, type ApiDeps } from './api-call.ts';
import { requestAnswerer } from './answer.ts';
import {
  hookUsage,
  makeApp,
  makeBoard,
  prepareHome,
  resolveOptions,
  watchLifecycle,
  type BridgeOptions,
} from './bridge-setup.ts';

export { relOfPath } from '@once-upon-a-diff/stories/diff';

export { API_ROUTES, STORY_ROUTES } from './route-table.ts';

/** The server, with the stores it serves from, for the CLI's startup line and the tests. Call .listen(port, '127.0.0.1'). */
export type Bridge = http.Server & {
  stories: StoryStore;
  inbox: Inbox;
  builds: Builds;
  board: Board;
  autoReview: AutoReview;
  /** the usage capture's counts (the tests flush them to read them back) */
  usage: UsageCounters;
};

export function createBridge(options: BridgeOptions): Bridge {
  const resolved = resolveOptions(options);
  const { home, token, log, extensionIds, pushWatchMs, now } = resolved;
  const extensionOrigins = new Set(extensionIds.map((id) => `chrome-extension://${id}`));
  if (!token) {
    throw new Error('the bridge needs a token');
  }
  prepareHome(home, resolved.keeper, log);
  const stories = new StoryStore({ home });
  // the first board build after a start must not spend a sync `git remote get-url` per story checkout on the loop
  void warmRepos(stories.list().map((story) => story.repo_path)).catch(() => undefined);
  const inbox = new Inbox(home);
  const { autoReview, builds, board } = makeBoard(resolved, stories);
  const portOf = () => (server.address() as { port: number }).port;
  const app = makeApp({
    home,
    token,
    now,
    log,
    portOf,
    parts: { stories, inbox, builds, board, autoReview },
  });
  const unhookUsage = hookUsage(app, board);
  const { allowedHostOf, checkSource, checkOrigin } = hostChecks({ home, extensionOrigins });
  const { startSession, handshake } = sessionRoutes({ token, allowedHostOf });
  const apiDeps: ApiDeps = {
    app,
    token,
    stories,
    allowedHostOf,
    seeExtension: extensionSeer({ home, app }),
  };
  const answer = requestAnswerer({
    checkSource,
    checkOrigin,
    servePage: pageServer(stories),
    startSession,
    handshake,
    apiCall: (req, url, send) => apiCall(apiDeps, req, url, send),
  });
  const server = http.createServer(async (req, res) => {
    const send = senderFor(res);
    try {
      await answer(req, send, portOf());
    } catch (caught) {
      answerError(caught, res, send, log);
    }
  });
  watchLifecycle(server, { home, token, app, board, unhookUsage });
  if (pushWatchMs > 0) {
    const timer = setInterval(() => autoReview.kickPushes(now()), pushWatchMs);
    timer.unref();
    server.once('close', () => clearInterval(timer));
  }
  return Object.assign(server, {
    stories,
    inbox,
    builds: app.builds,
    board,
    autoReview: app.autoReview,
    usage: app.usage,
  });
}

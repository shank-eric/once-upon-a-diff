// No CORS headers, so other web pages can't read anything the bridge says.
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

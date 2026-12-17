// Fields come from github.com's page: the body is checked, and a repo the board doesn't follow asks GitHub nothing.
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { GithubRefreshAnswer } from '@once-upon-a-diff/contracts/types';
import type { ApiRoute, App, Call } from '../types.ts';

/** How long the answer waits for GitHub's answers to land before it goes without them. */
const SETTLE_MS = 8000;
/** At most this many refreshes a minute (a loop in a page can't make the bridge ask GitHub without end). */
const PER_MINUTE = 20;
const calls = new WeakMap<App, number[]>();

/** Counts a refresh against the minute's cap: false when it is over. */
function allowed(app: App, now: number): boolean {
  const recent = (calls.get(app) ?? []).filter((when) => now - when < 60_000);
  if (recent.length >= PER_MINUTE) {
    calls.set(app, recent);
    return false;
  }
  calls.set(app, [...recent, now]);
  return true;
}

async function refresh({ app, body: raw, send }: Call) {
  const body = parseBody('githubRefresh', raw);
  const now = app.now();
  if (!allowed(app, now)) {
    throw new HttpError(429, 'too many refreshes: the poll will catch up', 'rate_limited');
  }
  const what = body.branch ?? `#${body.number}`;
  if (!app.autoReview.refresh({ repo: body.repo, branch: body.branch, number: body.number }, now)) {
    return send(200, { ok: true, refreshed: false, settled: true } satisfies GithubRefreshAnswer);
  }
  app.log(`github refresh ${body.repo} ${what} (${body.reason})`);
  // a build now, not one already running (it started before the stale mark): its stages ask GitHub for what is stale
  await app.board.rebuild();
  let timer: NodeJS.Timeout | undefined;
  const settled = await Promise.race([
    app.autoReview.idle().then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), SETTLE_MS);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  // the build above read the old answers: the next one reads the new
  app.board.refresh();
  return send(200, { ok: true, refreshed: true, settled } satisfies GithubRefreshAnswer);
}

export const githubRoutes: ApiRoute[] = [{ route: ROUTES.githubRefresh, handle: refresh }];

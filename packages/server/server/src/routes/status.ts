/*
 * /api/health, /api/status (the panel's status light and the PR pages'
 * listener check) and /api/prefs (settings kept across stories, such as Hide
 * whitespace).
 */
import { readPrefs, writePrefs } from '@once-upon-a-diff/foundation/settings';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { Listening } from '@once-upon-a-diff/core/features/listeners/service';
import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import {
  boardProblems,
  invariantRunsOf,
  type InvariantCard,
} from '@once-upon-a-diff/state/queues/backlog/board-invariants';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { parseBody } from '../validate.ts';
import type { ServedStory } from '@once-upon-a-diff/stories/types';
import type { ApiRoute, Call, StoryRoute } from '../types.ts';

/** The status light: bridge, story, and a Claude session listening. */
function status({ app, url, send }: Call) {
  // listeners are per repo, so this also works out the page's repo: the story's, or ?repo=
  const storyId = url.searchParams.get('story');
  const queryRepo = REPO_RE.test(url.searchParams.get('repo') || '')
    ? url.searchParams.get('repo')
    : null;
  let story: string | null | undefined;
  let repo = queryRepo;
  if (storyId) {
    story = app.stories.dirOf(storyId) ? storyId : null;
    if (story) {
      repo = storyRepo(readMeta(app.stories.dirOf(storyId) as string)) || queryRepo;
    }
  }
  const { home, version } = app;
  return send(
    200,
    new Listening(home).status({ version, story, repo, extensionSeen: app.extensionSeen }),
  );
}

/** GET or POST page settings: what /api/prefs answers. A POST's body is checked here, after the guards. */
const prefs = ({ app, req, body, send }: Call) =>
  req.method === 'GET'
    ? send(200, readPrefs(app.home))
    : send(200, writePrefs(parseBody('prefs', body), app.home));

/**
 * The same status light and page settings under a story's own path, for the local page, whose key reaches only
 * its story's routes: GET .../status and GET or POST .../prefs.
 */
export const storyStatusRoutes: StoryRoute[] = [
  {
    route: ROUTES.storyStatus,
    handle: ({ app, send }: Call, story: ServedStory) =>
      send(
        200,
        new Listening(app.home).status({
          version: app.version,
          story: story.id,
          repo: storyRepo(story.meta),
          extensionSeen: app.extensionSeen,
        }),
      ),
  },
  { route: ROUTES.storyPrefsRead, handle: prefs },
  { route: ROUTES.storyPrefsWrite, handle: prefs },
];

/** The board invariant problems on a built board, worked out once per build (the health reply is asked often). */
const problemsOf = new WeakMap<object, string[]>();

/** The invariants (ADR-26) on the board the bridge last built: no build is started to answer, so none before the first. */
function boardProblemsOf(app: Call['app']): string[] | undefined {
  const board = app.board.lastBuilt();
  if (!board) {
    return undefined;
  }
  const kept = problemsOf.get(board);
  if (kept) {
    return kept;
  }
  const found = [
    ...boardProblems({
      cards: board.lanes.flatMap((lane) => lane.cards) as InvariantCard[],
      items: new BacklogStore(app.home).items(),
      runs: invariantRunsOf(readAgents(app.home).agents),
    }),
    ...(app.board.columnProblemsOf(board) ?? []),
  ];
  problemsOf.set(board, found);
  return found;
}

export const statusRoutes: ApiRoute[] = [
  {
    route: ROUTES.health,
    handle: ({ app, send }) =>
      send(200, {
        ok: true,
        name: 'once-upon-bridge',
        version: app.version,
        board_problems: boardProblemsOf(app),
      }),
  },
  { route: ROUTES.status, handle: status },
  // page settings kept across stories and restarts (the local page's Hide whitespace)
  { route: ROUTES.prefsRead, handle: prefs },
  { route: ROUTES.prefsWrite, handle: prefs },
];

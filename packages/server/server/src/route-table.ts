import { statusRoutes, storyStatusRoutes } from './routes/status.ts';
import { usageRoutes, storyUsageRoutes } from './routes/usage.ts';
import { ROUTES, type AnyRoute } from '@once-upon-a-diff/contracts/routes';
import { catalogRoutes } from './routes/catalog.ts';
import { buildRoutes } from './routes/builds.ts';
import { questionRoutes } from './routes/questions.ts';
import { storyRoutes } from './routes/story.ts';
import { draftRoutes } from './routes/drafts.ts';
import { readRoutes } from './routes/reads.ts';
import { localStoryRoutes } from './routes/local-story.ts';
import { fixRoutes } from './routes/fixes.ts';
import { pullRequestRoutes } from './routes/pull-request.ts';
import { boardRoutes } from './routes/board.ts';
import { githubRoutes } from './routes/github.ts';
import type { ApiRoute, StoryRoute } from './types.ts';

/** /api/<path> routes (each is an entry in the contracts package's route table), checked in order. A route answers only its method. */
export const API_ROUTES: ApiRoute[] = [
  ...statusRoutes,
  ...catalogRoutes,
  ...buildRoutes,
  ...boardRoutes,
  ...githubRoutes,
  ...usageRoutes,
];
/** /api/stories/<id>/<what>[/<sub>] routes, by `what` ('' for the story itself). */
export const STORY_ROUTES: StoryRoute[] = [
  ...storyRoutes,
  ...questionRoutes,
  ...draftRoutes,
  ...readRoutes,
  ...localStoryRoutes,
  ...fixRoutes,
  ...pullRequestRoutes,
  ...storyStatusRoutes,
  ...storyUsageRoutes,
];
/** A route's key in the contracts package's table, for the usage counts (the object the handlers hold is the table's own). */
export const ROUTE_KEY = new Map<AnyRoute, string>(
  Object.entries(ROUTES).map(([key, route]) => [route as AnyRoute, key]),
);
/** The usage routes are not counted as use: they are the counting. */
export const NOT_COUNTED = new Set<AnyRoute>([
  ROUTES.usageCount,
  ROUTES.storyUsageCount,
] as AnyRoute[]);
export const STORY_PATH = /^\/api\/stories\/([^/]+)(?:\/([a-z]+)(?:\/([^/]+))?)?$/;

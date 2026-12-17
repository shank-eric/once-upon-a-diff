import { BRIDGE_ROUTES } from './bridge/routes.ts';
import { GITHUB_ROUTES } from './github/routes.ts';
import { BOARD_ROUTES } from './board/routes.ts';
import { STORY_ROUTES } from './story/routes.ts';
import type { Keys, Route } from './route-kit.ts';

export type { Keys, Route } from './route-kit.ts';
export type { SavedUi } from './story/routes.ts';

export const ROUTES = {
  ...BRIDGE_ROUTES,
  ...GITHUB_ROUTES,
  ...BOARD_ROUTES,
  ...STORY_ROUTES,
} as const;

export type RouteName = keyof typeof ROUTES;

/** Any route: a Route is read-only in its types, so each one fits. */
export type AnyRoute = Route<unknown, unknown, unknown, unknown>;

/** Whether the agent board page's key may make this call. */
export const boardKeyMay = (route: { keys: Keys }): boolean => route.keys === 'token+board';

/** Whether a local story's read-only key may make this call. */
export const viewKeyAllowed = (route: { keys: Keys }): boolean => route.keys === 'token+page+view';

/** What a route takes and gives, from the types it was written with. */
export type BodyOf<R extends AnyRoute> = NonNullable<R['types']>['body'];
export type AnswerOf<R extends AnyRoute> = NonNullable<R['types']>['answer'];
export type QueryOf<R extends AnyRoute> = NonNullable<R['types']>['query'];
export type ParamsOf<R extends AnyRoute> = NonNullable<R['types']>['params'];

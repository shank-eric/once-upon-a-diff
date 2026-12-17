/* No valibot: a page loads this file. */
import type { InferInput } from 'valibot';
import type * as schemas from './schemas.ts';

/** server/index.ts and server/page-key.ts enforce it and a test compares them. */
export type Keys = 'token' | 'token+board' | 'token+page' | 'token+page+view' | 'none';

/** One call. Body, answer, query and params are types only: the entry holds none of them. */
export interface Route<Body = undefined, Answer = unknown, Query = undefined, Params = undefined> {
  readonly method: 'GET' | 'POST';
  /** the full path, with `:name` where a value goes (a story's id, a note's id) */
  readonly path: string;
  /** a story route's name, the path segment after the story's id ('' for the story itself) */
  readonly what?: string;
  /** a story route's part after `what`, when it has a fixed one ('marks') or a value (':note') */
  readonly sub?: string;
  readonly keys: Keys;
  readonly types?: { body: Body; answer: Answer; query: Query; params: Params };
}

type Bodies = typeof schemas.BODIES;
/** The body a route takes, as a caller writes it (a schema's input). */
export type In<Name extends keyof Bodies> = InferInput<Bodies[Name]>;

/** A bridge-wide route, /api/<path>. */
export const api = <Body = undefined, Answer = unknown, Query = undefined>(
  method: 'GET' | 'POST',
  path: string,
  keys: Keys,
): Route<Body, Answer, Query> => ({ method, path, keys });

/** A story's route, /api/stories/<id>/<what>[/<sub>]. */
export const story = <Body = undefined, Answer = unknown, Params = { id: string }>(
  method: 'GET' | 'POST',
  what: string,
  keys: Keys,
  sub?: string,
): Route<Body, Answer, undefined, Params> => ({
  method,
  path: `/api/stories/:id${what ? `/${what}` : ''}${sub ? `/${sub}` : ''}`,
  what,
  ...(sub ? { sub } : {}),
  keys,
});

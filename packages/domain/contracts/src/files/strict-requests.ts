import { array, check, integer, looseObject, number, picklist, pipe, string } from 'valibot';
import { REPO_RE } from '@once-upon-a-diff/terms/patterns';
import { prKey } from '@once-upon-a-diff/terms/ids';
import { problemsOf, maybe, story, text, filled } from './strict-kit.ts';

/** a request's time as the writers put it (`toISOString`, or an older writer's without milliseconds): any time `Date` reads */
const when = pipe(
  string(),
  check((value) => !Number.isNaN(Date.parse(value)), 'is not an ISO time'),
);
const requested = { id: filled, requested_at: when };

const StrictBuild = looseObject({
  ...requested,
  status: picklist(['pending', 'done', 'failed']),
  number: maybe(pipe(number(), integer())),
  story: maybe(story),
});

/**
 * The problems with a build request a writer is about to put in builds.json under `key`: `owner/repo#N` (lower case) for a
 * PR's, `story:<id>` for a local story's rebuild. A PR's repo is `owner/name`.
 */
export function strictBuild(value: unknown, key: string): string[] {
  const found = problemsOf(StrictBuild, value);
  if (found.length || typeof value !== 'object' || value === null) {
    return found;
  }
  const build = value as { repo?: unknown; number?: unknown };
  if (typeof build.number === 'number') {
    if (typeof build.repo !== 'string' || !REPO_RE.test(build.repo)) {
      found.push('repo: is not owner/name');
    } else if (key !== prKey(build.repo, build.number)) {
      found.push(`key ${key} is not the PR's key`);
    }
  } else if (!key.startsWith('story:')) {
    found.push(`key ${key} has no PR number and is not story:<id>`);
  }
  return found;
}

const StrictFix = looseObject({
  ...requested,
  story,
  kind: picklist(['github', 'local']),
  status: picklist(['pending', 'done', 'failed', 'taken_back']),
  notes: maybe(
    array(
      looseObject({
        id: filled,
        path: filled,
        side: picklist(['L', 'R']),
        body: text,
      }),
    ),
  ),
});

/** The problems with a fix request a writer is about to put in fixes.json under `key` (its id). */
export function strictFixRequest(value: unknown, key: string): string[] {
  const found = problemsOf(StrictFix, value);
  const id = (value as { id?: unknown } | null)?.id;
  if (!found.length && id !== key) {
    found.push(`key ${key} is not the request's id`);
  }
  return found;
}

/** The parts of a build request that don't depend on the queue: fields it carries to `wait`, finishing rules, checks. */
import { REPO_RE, sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { Build, BuildRead } from '@once-upon-a-diff/contracts/files/schemas';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';
import type { Listener } from '../../records/listeners/listeners.ts';
import { buildText } from './build-text.ts';

/** Where the reviewer's reading stopped, for an update (sinceOf() in reads.ts, plus the story id). */
export interface UpdateSince {
  since_sha?: string | null;
  source?: string | null;
  read?: { chapter: string; title: string | null; sha: string | null; at: string }[];
  story?: string | null;
}

/** An error the route answers with status 400. */
export const badRequest = (message: string) => Object.assign(new Error(message), { status: 400 });

/** The reads a request carries, copied field by field. */
export const readsOf = (read: UpdateSince['read']) =>
  (read || []).map((entry) => ({
    chapter: entry.chapter,
    title: entry.title,
    sha: entry.sha,
    at: entry.at,
  }));

/** When a request was asked: the page's time if it is a date, else now. */
export const requestedAtOf = (requested_at: unknown): string =>
  Number.isFinite(Date.parse(requested_at as string))
    ? new Date(requested_at as string).toISOString()
    : new Date().toISOString();

/** The facts an update carries of where the reader stopped. */
export function sinceFacts(since: UpdateSince) {
  return {
    ...(since.since_sha ? { since_sha: since.since_sha, since_source: since.source } : {}),
    reads: readsOf(since.read),
    ...(since.story ? { story: since.story } : {}),
  };
}

/** A build request as a wait hands it to a session: the request, what it asks in words, and its update or rebuild fields. */
export interface BuildRequestEntry {
  type: 'build_request';
  id: string;
  at: string;
  repo?: string | null;
  number: number | null;
  url: string | null;
  requested_at: string;
  text: string;
  story?: string | null;
  mode?: Build['mode'];
  // an update
  base_sha?: string;
  retell?: boolean;
  since_sha?: string;
  since_source?: string | null;
  reads?: BuildRead[];
  // a rebuild
  kind?: Build['kind'];
  from_step?: number;
  guidance?: string | null;
  told_from?: string | null;
  story_dir?: string | null;
  local?: Build['local'];
}

/** The update fields a request carries to `wait` and `builds --json`. */
export const updateFields = (build: Build) =>
  build.mode === 'update'
    ? {
        mode: 'update' as const,
        base_sha: build.base_sha,
        retell: !!build.retell,
        since_sha: build.since_sha || build.base_sha,
        since_source: build.since_source || 'story',
        reads: build.reads || [],
        story: build.story || null,
        ...(build.kind === 'local'
          ? {
              kind: 'local' as const,
              story_dir: build.story_dir || null,
              ...(build.local ? { local: build.local } : {}),
            }
          : {}),
      }
    : {};
/** The rebuild fields a request carries to `wait` and `builds --json`. */
export const rebuildFields = (build: Build) => ({
  mode: build.mode,
  story: build.story,
  kind: build.kind || 'github',
  ...(build.from_step ? { from_step: build.from_step } : {}),
  guidance: build.guidance || null,
  told_from: build.told_from || null,
  story_dir: build.story_dir || null,
  ...(build.local ? { local: build.local } : {}),
});

/**
 * Does a story for the PR, told from `head`, finish this request? It does unless the request is an update and the
 * story is still the one told from the commit it was asked to update from. A rebuild is finished only by publishing
 * the story again (`published`), not by the story being there.
 */
export const storyFinishes = (
  build: Build | null,
  head: string | null | undefined,
  { published = false } = {},
): build is Build =>
  !!build &&
  build.status === 'pending' &&
  (isRebuild(build) ? published : !(build.mode === 'update' && head === build.base_sha));

/** The PR number, after checking `repo` and `number` (a bad one throws with status 400). */
export function checkedPr(repo: string, number: number | string): number {
  if (!REPO_RE.test(String(repo || ''))) {
    throw badRequest('bad repo');
  }
  const prNumber = Number(number);
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw badRequest('bad number');
  }
  return prNumber;
}

/** What decides which waits take a request: a story's own listener, or the repo's. */
export interface HandScope {
  repo: string | null;
  story: string | null;
  /** the live listeners of other sessions that take a story's requests */
  storyTakers: Pick<Listener, 'story'>[];
}

/** A request is a story's own when it is a rebuild, or an update of a local story. */
const isStoryRequest = (build: Build): boolean => isRebuild(build) || build.kind === 'local';

/**
 * Should a wait with this scope take the request? A story wait takes that story's own requests and nothing else. A repo or
 * catch-all wait leaves a story's request to the story's own listener while one is live.
 */
export function handsTo(build: Build, { repo, story, storyTakers }: HandScope): boolean {
  if (story) {
    // a story's own listener takes its rebuilds and, for a local story, its updates (a PR's update is the repo's)
    return isStoryRequest(build) && build.story === story;
  }
  if (repo && !sameRepo(build.repo, repo)) {
    return false;
  }
  return !(isStoryRequest(build) && storyTakers.some((listener) => listener.story === build.story));
}

/** A request as `wait` hands it to a session. */
export const entryOf = (build: Build, reader: string): BuildRequestEntry => ({
  type: 'build_request',
  id: build.id,
  at: build.requested_at,
  repo: build.repo,
  number: build.number,
  url: build.url,
  requested_at: build.requested_at,
  ...(isRebuild(build) ? rebuildFields(build) : updateFields(build)),
  text: buildText(build, reader),
});

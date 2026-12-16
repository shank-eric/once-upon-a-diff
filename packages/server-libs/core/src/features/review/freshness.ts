/**
 * Is a PR story up to date with the PR's latest commit? The story's meta
 * says which head it was told from (once-upon's pr.json). The
 * bridge reads the PR's current head and, when it differs, what changed
 * between the two, with read-only host calls cached for 60s: the PR's head
 * commit, and the comparison of the story head with it (commits and files since).
 */
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { parseHunkHeader } from '@once-upon-a-diff/stories/diff';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { github } from '@once-upon-a-diff/foundation/gh';
import { prKey } from '@once-upon-a-diff/terms/ids';
import { SHA_RE, sameSha } from '@once-upon-a-diff/terms/text';
import type { FreshUpdate, Freshness } from '@once-upon-a-diff/contracts/types';
import type { Comparison } from '@once-upon-a-diff/adapters/host-types';
import type { Build } from '@once-upon-a-diff/state/queues/requests/builds';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { localChanges, liveRange, localFreshness, type FileChange } from './local-freshness.ts';
import { touchedBy, type FreshnessChapterFiles } from './touched-chapters.ts';

export { localChanges, liveRange, type FileChange } from './local-freshness.ts';

const TTL_MS = GITHUB_WINDOWS.freshness;
const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return hit.value as T;
  }
  const value = await compute();
  cache.set(key, { at: Date.now(), value });
  return value;
}
export const clearFreshness = () => cache.clear();

/** A patch's hunks, old side: [{oldStart, oldLines}] */
const hunksOf = (patch: string | undefined) =>
  String(patch || '')
    .split(/\r?\n/)
    .flatMap((line) => {
      const hunk = parseHunkHeader(line);
      return hunk ? [{ oldStart: hunk.oldStart, oldLines: hunk.oldLines }] : [];
    });

/**
 * What changed from `sha` to the story's head: Map(path -> {kind, hunks: [{oldStart, oldLines}]}).
 * A PR story asks gh's compare (read-only, cached 60s); a local story asks git (localChanges), `thenBase` being the base
 * the read at `sha` had (the story's told base, else its base, when the read didn't keep one). Throws when it can't tell.
 */
export async function changesSince(
  meta: StoryMeta,
  sha: string | null,
  thenBase: string | null = null,
): Promise<Map<string, FileChange>> {
  const live =
    meta.kind === 'local' ? liveRange(meta) : { base: meta.base_oid, head: meta.head_oid };
  if (!sha || !live.head || sha === live.head) {
    return new Map();
  }
  if (meta.kind === 'local') {
    return localChangesSince(meta, { base: live.base, head: live.head }, { sha, thenBase });
  }
  return prChangesSince(meta, sha);
}

function localChangesSince(
  meta: StoryMeta,
  live: { base: string | null | undefined; head: string },
  { sha, thenBase }: { sha: string; thenBase: string | null },
): Map<string, FileChange> {
  return localChanges(
    gitDirOf(meta),
    { base: thenBase || meta.told_base_oid || live.base || sha, head: sha },
    { base: live.base || sha, head: live.head },
  );
}

async function prChangesSince(meta: StoryMeta, sha: string): Promise<Map<string, FileChange>> {
  const out = new Map<string, FileChange>();
  const cmp = await cached(`cmp ${meta.repo} ${sha} ${meta.head_oid}`, () =>
    github.compare(meta.repo as string, sha, meta.head_oid as string),
  );
  for (const file of cmp.files) {
    out.set(file.previousPath || file.path, {
      kind: file.change,
      hunks: hunksOf(file.patch),
    });
  }
  return out;
}

/** How many commits `to` is ahead of `from` (gh compare, read-only, cached 60s with freshness's), or null. */
export async function newerCount(
  repo: string,
  from: string,
  toSha: string,
): Promise<number | null> {
  const cmp = await cached(`cmp ${repo} ${from} ${toSha}`, () => github.compare(repo, from, toSha));
  return cmp.ahead;
}

export const currentHead = (repo: string, number: number | string): Promise<string> =>
  cached(`head ${prKey(repo, number)}`, () => github.prHeadSha(repo, Number(number)));

/** Whether the build is a finished update from a commit other than the story's head: the kind `updatedInPlace` can compare. */
export function isFinishedUpdateFrom(build: Build | null, story: string): build is Build {
  if (!build) {
    return false;
  }
  const isFinishedUpdate = build.status === 'done' && build.mode === 'update';
  const hasBaseSha = SHA_RE.test(String(build.base_sha || ''));
  const startsElsewhere = !sameSha(build.base_sha, story);
  return isFinishedUpdate && hasBaseSha && startsElsewhere;
}

/**
 * An update that rewrote the story in place, with no "Since you read it" chapter for it: the last build for the PR was
 * a finished update from an older commit, and no chapter covers that range. Then the panel can still say what's new,
 * from GitHub's compare of the old head with the story's. Null when there's nothing to say or gh can't tell.
 */
async function updatedInPlace(
  meta: StoryMeta,
  chapters: FreshnessChapterFiles[],
  lastBuild: Build | null,
): Promise<FreshUpdate | null> {
  const build = lastBuild;
  const story = meta.head_oid;
  if (!story || !isFinishedUpdateFrom(build, story)) {
    return null;
  }
  if (chapters.some((chapter) => chapter.since && sameSha(chapter.since.to, story))) {
    return null;
  } // a "Since you read it" chapter tells it
  let cmp: Comparison;
  try {
    cmp = await cached(`cmp ${meta.repo} ${build.base_sha} ${story}`, () =>
      github.compare(meta.repo as string, build.base_sha as string, story),
    );
  } catch {
    return null;
  }
  if (cmp.status === 'diverged' || cmp.status === 'behind') {
    return null;
  } // a rebase: the range diff wouldn't mean much
  const changed = cmp.files.map((file) => file.path);
  const set = new Set(changed);
  return {
    from: build.base_sha as string,
    to: story,
    retold: !!build.retell,
    at: build.done_at || null,
    newer: cmp.ahead ?? 0,
    changed_files: changed,
    chapters_touched: touchedBy(chapters, set),
  };
}

/**
 * {state: 'current'|'stale'|'unknown', story_head, current_head, newer, rewritten, changed_files, chapters_touched, updated, error}
 * chapters_touched: the chapters that list a file changed since the story's head.
 * updated: on a current story, updatedInPlace() for the PR's last build (`lastBuild`, from builds.json), or null.
 */
export async function freshness(
  meta: StoryMeta,
  chapters: FreshnessChapterFiles[],
  { lastBuild = null }: { lastBuild?: Build | null } = {},
): Promise<Freshness> {
  if (meta.kind === 'local') {
    return localFreshness(meta, chapters);
  }
  if (meta.kind !== 'github' || !meta.repo || !meta.number) {
    return { state: 'n/a' };
  }
  const story = meta.head_oid || null;
  if (!story) {
    return {
      state: 'unknown',
      story_head: null,
      error: "the story doesn't say which commit it was told from (re-render it with once-upon)",
    };
  }
  return prFreshness(
    meta,
    { repo: meta.repo, number: meta.number, story },
    { chapters, lastBuild },
  );
}

async function prFreshness(
  meta: StoryMeta,
  pr: { repo: string; number: number | string; story: string },
  { chapters, lastBuild }: { chapters: FreshnessChapterFiles[]; lastBuild: Build | null },
): Promise<Freshness> {
  const { repo, number, story } = pr;
  let head: string;
  try {
    head = await currentHead(repo, number);
  } catch (e) {
    return {
      state: 'unknown',
      story_head: story,
      error: `couldn't read the PR's head with gh: ${(e as Error).message}`,
    };
  }
  if (head === story) {
    return {
      state: 'current',
      story_head: story,
      current_head: head,
      newer: 0,
      changed_files: [],
      chapters_touched: [],
      updated: await updatedInPlace(meta, chapters, lastBuild),
    };
  }
  return stalePr({ repo, story, head }, chapters);
}

async function stalePr(
  { repo, story, head }: { repo: string; story: string; head: string },
  chapters: FreshnessChapterFiles[],
): Promise<Freshness> {
  let cmp: Comparison;
  try {
    cmp = await cached(`cmp ${repo} ${story} ${head}`, () => github.compare(repo, story, head));
  } catch (e) {
    return {
      state: 'stale',
      story_head: story,
      current_head: head,
      newer: null,
      changed_files: [],
      chapters_touched: [],
      error: `couldn't compare the commits: ${(e as Error).message}`,
    };
  }
  const changed = cmp.files.map((file) => file.path);
  return {
    state: 'stale',
    story_head: story,
    current_head: head,
    newer: cmp.ahead ?? 0,
    rewritten: cmp.status === 'diverged' || cmp.status === 'behind', // a force-push or rebase since the story
    changed_files: changed,
    chapters_touched: touchedBy(chapters, new Set(changed)),
  };
}

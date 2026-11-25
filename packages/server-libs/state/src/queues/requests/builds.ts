/**
 * Build requests: "there's no story for this PR yet, please write one", "bring
 * it up to the PR's latest commit" (mode 'update'), and "tell it again"
 * (mode 'rebuild', or 'rebuild_from' with from_step: stories/src/rebuild.ts).
 *
 * The extension's Build story button posts {repo, number, url, requested_at}.
 * The bridge keeps the request in <home>/builds.json, the one record of it:
 * `once-upon wait` hands queued ones to a Claude session as `build_request`
 * entries, and every tab on that PR shows Queued or Building. A request is
 * finished by its story turning up (`once-upon publish`, or a status call
 * that notices the story), or by `once-upon done <id>`. A rebuild is finished
 * only by publishing the story again (publish, or `once-upon local` for a
 * local story), since the story was there all along.
 *
 * A PR has one request at a time (key owner/repo#N), whatever its mode. A local
 * story's rebuild is keyed by the story (story:<id>). A rebuild goes to the
 * story's own listener (`wait --story`) while one that takes build requests is
 * live, else to the repo's, as its questions do.
 */
import path from 'node:path';
import { newId } from '@once-upon-a-diff/foundation/ids';
import { sameRepo, REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { SHA_RE, plural, shortSha, sameSha } from '@once-upon-a-diff/terms/text';
import { prKey, storyBuildKey } from '@once-upon-a-diff/terms/ids';
import { readerOf } from '@once-upon-a-diff/foundation/settings';
import { readBuild, type Build, type BuildRead } from '@once-upon-a-diff/contracts/files/schemas';
import { strictBuild } from '@once-upon-a-diff/contracts/files/strict';
import { RequestQueue } from './queue.ts';
import { listeners } from '../../records/listeners/listeners.ts';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { isRebuild, REBUILD_MODES } from '@once-upon-a-diff/stories/rebuild';
import { storyRepo } from '@once-upon-a-diff/stories/meta';
import type { Listener } from '../../records/listeners/listeners.ts';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';

/** A build request, as builds.json keeps it: its format is the contracts package's (contracts/src/files/schemas.ts). */
export type { Build };

/** Where the reviewer's reading stopped, for an update (sinceOf() in reads.ts, plus the story id). */
interface UpdateSince {
  since_sha?: string | null;
  source?: string | null;
  read?: { chapter: string; title: string | null; sha: string | null; at: string }[];
  story?: string | null;
}

/** The facts an update carries of where the reader stopped. */
function sinceFacts(since: UpdateSince) {
  return {
    ...(since.since_sha ? { since_sha: since.since_sha, since_source: since.source } : {}),
    reads: (since.read || []).map((read) => ({
      chapter: read.chapter,
      title: read.title,
      sha: read.sha,
      at: read.at,
    })),
    ...(since.story ? { story: since.story } : {}),
  };
}

type BuildState = Build['status'] | 'building' | 'queued' | 'none';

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

/** The Build story or Update button's request, as the page sends it: request() checks each field. */
export interface BuildAsk {
  repo: string;
  number: number | string;
  requested_at?: string;
  mode?: string;
  base_sha?: string;
  retell?: boolean;
  since?: UpdateSince | null;
}

/** A Rebuild, as the panel asks for it (requestRebuild checks it). */
export interface RebuildRequest {
  story: string;
  meta: StoryMeta | null;
  mode: string;
  from_step?: unknown;
  guidance?: unknown;
  chapters: number;
  story_dir?: string | null;
  requested_at?: unknown;
}

/** A local story's Update, as the panel asks for it (requestStoryUpdate checks it): `since` is sinceOf() in reads.ts. */
export interface StoryUpdateRequest {
  story: string;
  meta: StoryMeta | null;
  since: UpdateSince | null;
  story_dir?: string | null;
  requested_at?: unknown;
}

const MAX_GUIDANCE = 2000;

/** What a rebuild is of, in words: owner/repo#N, or the local story and its range. */
const subjectOf = (build: Build) =>
  build.number
    ? `${build.repo}#${build.number}`
    : `the local story ${build.story}${build.local ? ` (${build.local.repo_path}, ${build.local.base}..${build.local.head})` : ''}`;

/** A rebuild request in a line: what to keep, what to re-tell, and the reviewer's note on what should change. */
function rebuildText(build: Build): string {
  const from = Number(build.from_step) || 1;
  const where = build.story_dir ? ` The published story: ${build.story_dir}/chapters.json.` : '';
  const why = build.guidance ? ` What should change: "${build.guidance}"` : '';
  const what =
    from > 1
      ? `Rebuild the story for ${subjectOf(build)} from chapter ${from}: keep chapters 1-${from - 1} exactly as published, re-tell chapter ${from} and the rest, and place every file and hunk they don't already tell.`
      : `Rebuild the story for ${subjectOf(build)} from scratch on its current diff, keeping its id.`;
  return `${what}${where}${why}`;
}

/**
 * What a request asks for, in a line for the inbox and `wait`. An update is an addendum by default: one new
 * "Since you read it" chapter for since_sha..the PR's head, first, with the other chapters kept. retell asks for a
 * whole new story (a rebase, or a big rework).
 */
export function buildText(build: Build, reader = "the reviewer's"): string {
  const pr = build.number ? `${build.repo}#${build.number}` : subjectOf(build);
  if (isRebuild(build)) {
    return rebuildText(build);
  }
  if (build.kind === 'local' && build.mode === 'update') {
    const why = build.since_source === 'read' ? `, where ${reader} reading stopped` : '';
    return `Update the story for ${pr} (told over ${shortSha(build.base_sha)}): put a "Since you read it" chapter first for what changed since ${shortSha(build.since_sha || build.base_sha)}${why} (\`once-upon since --story ${build.story}\` lists it), keep the other chapters${build.story_dir ? ` (${build.story_dir}/chapters.json)` : ''}, then \`once-upon local --chapters\``;
  }
  if (build.mode !== 'update') {
    return `Build a story for ${pr}: ${build.url}`;
  }
  if (build.retell) {
    return `Re-tell the story for ${pr} from scratch at the PR's latest commit (it was told from ${shortSha(build.base_sha)}): ${build.url}`;
  }
  const since = build.since_sha || build.base_sha;
  const why = build.since_source === 'read' ? `, where ${reader} reading stopped` : '';
  return `Update the story for ${pr} (told from ${shortSha(build.base_sha)}): put a "Since you read it" chapter first for ${shortSha(since)}..the PR's head${why}, and keep the other chapters: ${build.url}`;
}
/** One line on an update: an addendum from where, or a re-tell. */
export function updateOf(build: Partial<Build>, reader = "the reviewer's"): string {
  if (isRebuild(build)) {
    const from = Number(build.from_step) || 1;
    return (
      (from > 1 ? `rebuild from chapter ${from} (1-${from - 1} kept)` : 'rebuild from scratch') +
      (build.guidance ? `: "${build.guidance}"` : '')
    );
  }
  if (build.mode !== 'update') {
    return '';
  }
  if (build.retell) {
    return `re-tell from scratch (the story was told from ${shortSha(build.base_sha)})`;
  }
  const reads = build.reads || [];
  const since = build.since_sha || build.base_sha;
  return (
    `update: "Since you read it" from ${shortSha(since)}` +
    (build.since_source === 'read'
      ? ` (where ${reader} reading stopped; ${plural(reads.length, 'chapter')} read)`
      : " (the story's old head; no chapters read)")
  );
}
/** The update fields a request carries to `wait` and `builds --json`. */
const updateFields = (build: Build) =>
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
const rebuildFields = (build: Build) => ({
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
function checkedPr(repo: string, number: number | string): number {
  if (!REPO_RE.test(String(repo || ''))) {
    throw Object.assign(new Error('bad repo'), { status: 400 });
  }
  const prNumber = Number(number);
  if (!Number.isInteger(prNumber) || prNumber < 1) {
    throw Object.assign(new Error('bad number'), { status: 400 });
  }
  return prNumber;
}

export class Builds {
  declare home: string;
  declare file: string;
  declare queue: RequestQueue<Build>;
  constructor(home: string) {
    this.home = home;
    this.file = path.join(home, 'builds.json');
    this.queue = new RequestQueue<Build>(this.file, {
      claimFreshMs: SESSION_QUIET_MS,
      check: readBuild,
      strict: strictBuild,
    });
  }

  all(): Record<string, Build> {
    return this.queue.all();
  }
  /** Replaces the whole file, under its lock. */
  save(all: Record<string, Build>): void {
    this.queue.update((current) => {
      Object.keys(current).forEach((key) => delete current[key]);
      Object.assign(current, all);
    });
  }

  get(repo: string, number: number | string): Build | null {
    return this.all()[prKey(repo, Number(number))] || null;
  }
  /** The story's rebuild request (pending or the last one), or null: a PR story's under its PR, a local one's under its id. */
  rebuildOf(id: string, meta: StoryMeta | null): Build | null {
    const build =
      meta && meta.kind === 'github' && meta.repo && meta.number
        ? this.get(meta.repo, meta.number)
        : this.all()[storyBuildKey(id)] || null;
    return isRebuild(build) && build!.story === id ? build : null;
  }
  pending(): Build[] {
    return this.queue.pending();
  }

  /**
   * A pending request is "queued" until a listener claims it, then "building" while the claim is fresh.
   * `once-upon wait` claims each request it hands over. On a long build, `once-upon builds --start <id>`
   * refreshes the claim. A claim with no refresh for SESSION_QUIET_MS goes back to queued, and the next wait
   * hands it out again.
   */
  stateOf(build: Build | null, now = Date.now()): BuildState {
    if (!build) {
      return 'none';
    }
    if (build.status !== 'pending') {
      return build.status;
    }
    return this.queue.queued(build, now) ? 'queued' : 'building';
  }
  /** The request with its state, for the pages. */
  view(build: Build | null) {
    return build ? { ...build, state: this.stateOf(build) } : null;
  }

  claim(idOrKey: string, consumer: string | null): Build | null {
    return this.queue.claim(idOrKey, consumer);
  }

  /**
   * The build requests a wait should hand over: queued ones (never claimed, or a claim gone stale) for its repo,
   * or every repo when it has no --repo, oldest first. They come from builds.json, so ones asked before the
   * consumer started waiting aren't missed. Each is claimed for the consumer in the same locked write, so another
   * listener doesn't get it too.
   * A story wait (`story`) takes that story's rebuilds and nothing else. A repo or catch-all wait leaves a rebuild
   * to the story's own listener while one that takes build requests is live (`live`: listeners()).
   */
  toHand(
    consumer: string,
    {
      repo = null,
      story = null,
      live = null,
    }: {
      repo?: string | null;
      story?: string | null;
      live?: Pick<Listener, 'consumer' | 'live' | 'story' | 'builds'>[] | null;
    } = {},
  ): BuildRequestEntry[] {
    const storyTakers = (live || listeners(this.home)).filter(
      (listener) =>
        listener.live && listener.story && listener.builds && listener.consumer !== consumer,
    );
    const mine = (build: Build) => {
      if (story) {
        // a story's own listener takes its rebuilds and, for a local story, its updates (a PR's update is the repo's)
        return (isRebuild(build) || build.kind === 'local') && build.story === story;
      }
      if (repo && !sameRepo(build.repo, repo)) {
        return false;
      }
      return !(
        (isRebuild(build) || build.kind === 'local') &&
        storyTakers.some((listener) => listener.story === build.story)
      );
    };
    const reader = readerOf(this.home);
    return this.queue.take(consumer, mine).map((build) => ({
      type: 'build_request' as const,
      id: build.id,
      at: build.requested_at,
      repo: build.repo,
      number: build.number,
      url: build.url,
      requested_at: build.requested_at,
      ...(isRebuild(build) ? rebuildFields(build) : updateFields(build)),
      text: buildText(build, reader),
    }));
  }

  /** What a request does to a build already pending for the PR: it stands, but the later of an Update and a Re-tell click wins while no session has taken it. */
  private keepPending(old: Build, update: boolean, retell: boolean): Build {
    // a rebuild asked from the panel stands until it's done
    if (isRebuild(old)) {
      return old;
    }
    // Update (new commits) and Re-tell from scratch: the later click wins while no session has taken it
    const switches =
      update &&
      old.mode === 'update' &&
      !!retell !== !!old.retell &&
      this.stateOf(old) === 'queued';
    if (!switches) {
      return old;
    }
    delete old.retell;
    if (retell) {
      old.retell = true;
    }
    return old;
  }

  /**
   * A new request, or the pending one already there for that PR. Throws on a bad repo or number. The URL is always rebuilt from them.
   * An update can carry `retell` (a whole new story instead of a "Since you read it" chapter) and `since` (sinceOf() in reads.ts,
   * plus the story id): where the reviewer's reading stopped. A queued update can still switch between the two.
   */
  request({
    repo,
    number,
    requested_at,
    mode,
    base_sha,
    retell = false,
    since = null,
  }: BuildAsk): Build {
    const prNumber = checkedPr(repo, number);
    const url = prUrl(repo, prNumber); // always this PR's own URL, whatever the page sent
    return this.queue.update((all) => {
      const key = prKey(repo, Number(prNumber));
      const update = mode === 'update' && SHA_RE.test(String(base_sha || ''));
      const old = all[key];
      if (old && old.status === 'pending') {
        return this.keepPending(old, update, retell);
      }
      const requestedAt = Number.isFinite(Date.parse(requested_at as string))
        ? new Date(requested_at as string).toISOString()
        : new Date().toISOString();
      const where = update && since ? sinceFacts(since) : {};
      const build: Build = {
        id: newId('b'),
        repo,
        number: prNumber,
        url,
        requested_at: requestedAt,
        status: 'pending',
        ...(update
          ? { mode: 'update' as const, base_sha, ...(retell ? { retell: true } : {}), ...where }
          : {}),
      };
      all[key] = build;
      return build;
    });
  }

  /**
   * A rebuild of a story the bridge serves: {story (its id), meta (its meta.json), mode ('rebuild' or 'rebuild_from'),
   * from_step (rebuild_from: the first chapter to re-tell, 2..chapters; 1 is a whole rebuild), guidance (what should
   * change, optional), chapters (how many it has), story_dir}. Throws on a bad mode or step. A pending request for the
   * story that no session has taken yet gives way to it (the later click wins); one being built stands, and comes back.
   */
  requestRebuild({
    story,
    meta,
    mode,
    from_step,
    guidance,
    chapters,
    story_dir = null,
    requested_at,
  }: RebuildRequest): Build {
    const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
    if (!STORY_ID_RE.test(String(story || '')) || !meta) {
      throw bad('bad story');
    }
    if (!REBUILD_MODES.includes(mode)) {
      throw bad(`mode is one of ${REBUILD_MODES.join(', ')}`);
    }
    const from = mode === 'rebuild_from' ? Number(from_step) : 1;
    if (!Number.isInteger(from) || from < 1 || from > Number(chapters)) {
      throw bad(`from_step is a chapter of the story, 1 to ${chapters}`);
    }
    const github = meta.kind === 'github';
    if (github && (!REPO_RE.test(String(meta.repo || '')) || !(Number(meta.number) > 0))) {
      throw bad("the story doesn't say which PR it is");
    }
    return this.queue.update((all) => {
      const key = github ? prKey(meta.repo as string, Number(meta.number)) : storyBuildKey(story);
      const old = all[key];
      if (old && old.status === 'pending' && this.stateOf(old) !== 'queued') {
        return old;
      }
      const note = typeof guidance === 'string' ? guidance.trim().slice(0, MAX_GUIDANCE) : '';
      const build: Build = {
        id: old && old.status === 'pending' ? old.id : newId('b'),
        repo: github ? meta.repo : storyRepo(meta),
        number: github ? Number(meta.number) : null,
        url: github ? prUrl(meta.repo as string, Number(meta.number)) : null,
        requested_at: Number.isFinite(Date.parse(requested_at as string))
          ? new Date(requested_at as string).toISOString()
          : new Date().toISOString(),
        status: 'pending',
        mode: from > 1 ? 'rebuild_from' : 'rebuild',
        story,
        kind: github ? 'github' : 'local',
        ...(from > 1 ? { from_step: from } : {}),
        ...(note ? { guidance: note } : {}),
        told_from: meta.head_oid || null,
        story_dir,
        ...(github
          ? {}
          : { local: { repo_path: meta.repo_path, base: meta.base, head: meta.head } }),
      };
      all[key] = build;
      return build;
    });
  }

  /**
   * An Update of a local story (it follows its branch, so no PR): `since` says where the reviewer's reading stopped (sinceOf())
   * and `meta` is the story's meta.json, which must say what its chapters were told over (told_head_oid). Keyed by the story
   * (story:<id>) like its rebuild. A pending request no session has taken gives way to it unless it is a rebuild, which stands
   * (a re-tell is the bigger ask); one being built stands too, and comes back.
   */
  requestStoryUpdate({
    story,
    meta,
    since,
    story_dir = null,
    requested_at,
  }: StoryUpdateRequest): Build {
    const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
    if (!STORY_ID_RE.test(String(story || '')) || !meta) {
      throw bad('bad story');
    }
    const told = meta.told_head_oid;
    if (meta.kind !== 'local' || !told || !SHA_RE.test(told)) {
      throw bad("the story doesn't say which commits it was told over");
    }
    return this.queue.update((all) => {
      const key = storyBuildKey(story);
      const old = all[key];
      if (old && old.status === 'pending' && (isRebuild(old) || this.stateOf(old) !== 'queued')) {
        return old;
      }
      const build: Build = {
        id: old && old.status === 'pending' ? old.id : newId('b'),
        repo: storyRepo(meta),
        number: null,
        url: null,
        requested_at: Number.isFinite(Date.parse(requested_at as string))
          ? new Date(requested_at as string).toISOString()
          : new Date().toISOString(),
        status: 'pending',
        mode: 'update',
        story,
        kind: 'local',
        base_sha: told,
        since_sha: since?.since_sha || told,
        since_source: since?.since_sha ? since.source || 'story' : 'story',
        reads: (since?.read || []).map((read) => ({
          chapter: read.chapter,
          title: read.title,
          sha: read.sha,
          at: read.at,
        })),
        story_dir,
        local: { repo_path: meta.repo_path, base: meta.base, head: meta.head },
      };
      all[key] = build;
      return build;
    });
  }

  /** The story's pending Update (a local story's, keyed by it), or null. */
  updateOf(id: string): Build | null {
    const build = this.all()[storyBuildKey(id)];
    return build &&
      build.status === 'pending' &&
      build.mode === 'update' &&
      build.story === id &&
      build.kind === 'local'
      ? build
      : null;
  }

  /** Mark a request finished, by id or by repo#number (or story:<id>). */
  done(
    idOrKey: string,
    {
      story = null,
      failed = false,
      note = null,
    }: { story?: string | null; failed?: boolean; note?: string | null } = {},
  ): Build | null {
    return this.queue.finish(idOrKey, (build) => ({
      status: failed ? 'failed' : 'done',
      story: story || build.story || null,
      note,
    }));
  }

  /**
   * A story for the PR turned up (or was published again: `published`): finish its pending request when storyFinishes
   * says so, judged on the request as it is under the lock. Returns the request either way. `note` says what a rebuild kept.
   */
  settle(
    repo: string,
    number: number,
    {
      story,
      head = null,
      published = false,
      note = null,
    }: { story: string; head?: string | null; published?: boolean; note?: string | null },
  ): Build | null {
    return this.finishIf(prKey(repo, Number(number)), head, { published, story, note });
  }
  /** A local story was written again: finish its pending rebuild. */
  settleStory(id: string, { note = null }: { note?: string | null } = {}): Build | null {
    return this.finishIf(storyBuildKey(id), null, { published: true, story: id, note });
  }
  private finishIf(
    key: string,
    head: string | null,
    { published, story, note }: { published: boolean; story: string; note: string | null },
  ): Build | null {
    return this.queue.finish(key, (build) =>
      storyFinishes(build, head, { published })
        ? { status: 'done', story: story || build.story || null, note }
        : null,
    );
  }
  /**
   * A session builds this PR's story by itself (the once-upon skill, no panel click): the PR's pending request is claimed
   * for `consumer`, or one is filed already claimed, so the PR page shows Building from the first poll and no listener
   * hands it out a second time. Calling it again refreshes the claim. A request another consumer holds a fresh claim on
   * (a listener partway through it) is not taken: this throws, naming the holder.
   * `story` is the PR's story when it has one, and `head` the PR's head when the caller knows it. A new request is then
   * an update of the story when the head moved past the story's, else a rebuild of it: an update at the same head would
   * never be finished by a republish, and a rebuild is finished by any publish (see storyFinishes).
   * Like a button's request it ends at the first publish (the skeleton), or by `done`; a claim left to go stale reads Queued.
   */
  begin(
    repo: string,
    number: number | string,
    {
      consumer,
      story = null,
      head = null,
    }: {
      consumer: string;
      story?: { id: string; dir: string | null; head_oid?: string | null } | null;
      head?: string | null;
    },
  ): Build {
    const prNumber = checkedPr(repo, number);
    return this.queue.update((all) => {
      const key = prKey(repo, prNumber);
      const old = all[key];
      const stamp = { claimed_by: consumer, claimed_at: new Date().toISOString() };
      if (old && old.status === 'pending') {
        if (old.claimed_by && old.claimed_by !== consumer && !this.queue.queued(old)) {
          throw new Error(
            `${repo}#${prNumber} is already being built by ${old.claimed_by} (claimed ${old.claimed_at}): ask the reviewer before taking it over`,
          );
        }
        return Object.assign(old, stamp);
      }
      const told = story?.head_oid || null;
      const moved = !!(story && told && SHA_RE.test(told) && head && !sameSha(head, told));
      let asked: Partial<Build> = {};
      if (story && moved) {
        asked = { mode: 'update', base_sha: told as string, story: story.id };
      } else if (story) {
        asked = {
          mode: 'rebuild',
          story: story.id,
          kind: 'github',
          told_from: told,
          story_dir: story.dir,
        };
      }
      const build: Build = {
        id: newId('b'),
        repo,
        number: prNumber,
        url: prUrl(repo, prNumber),
        requested_at: stamp.claimed_at,
        status: 'pending',
        ...asked,
        ...stamp,
      };
      all[key] = build;
      return build;
    });
  }
}

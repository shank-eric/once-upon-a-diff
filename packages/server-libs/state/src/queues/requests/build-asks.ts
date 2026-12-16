/** What a request for a story becomes: its checks, and the record builds.json keeps for it. */
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { SHA_RE } from '@once-upon-a-diff/terms/text';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { prKey, storyBuildKey } from '@once-upon-a-diff/terms/ids';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import type { Build } from '@once-upon-a-diff/contracts/files/schemas';
import { REBUILD_MODES } from '@once-upon-a-diff/stories/rebuild';
import { storyRepo } from '@once-upon-a-diff/stories/meta';
import { requireWorktree } from '@once-upon-a-diff/stories/git-dir';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { badRequest, readsOf, requestedAtOf, sinceFacts, type UpdateSince } from './build-facts.ts';

const MAX_GUIDANCE = 2000;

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

/** The id of the pending request a new one takes over, else a new id. */
export const pendingOrNewId = (old: Build | undefined): string =>
  old && old.status === 'pending' ? old.id : newId('b');

const localOf = (story: string, meta: StoryMeta) => ({
  repo_path: requireWorktree(story, meta),
  base: meta.base,
  head: meta.head,
});

/** Is this ask an update of a story told from a real commit? */
export const isUpdateAsk = ({ mode, base_sha }: BuildAsk): boolean =>
  mode === 'update' && SHA_RE.test(String(base_sha || ''));

/** A new request from the Build story or Update button: a build, or an update when `update`. */
export function askRecord(ask: BuildAsk, prNumber: number, update: boolean): Build {
  const { repo, retell, since } = ask;
  const where = update && since ? sinceFacts(since) : {};
  return {
    id: newId('b'),
    repo,
    number: prNumber,
    url: prUrl(repo, prNumber), // always this PR's own URL, whatever the page sent
    requested_at: requestedAtOf(ask.requested_at),
    status: 'pending',
    ...(update
      ? {
          mode: 'update' as const,
          base_sha: ask.base_sha,
          ...(retell ? { retell: true } : {}),
          ...where,
        }
      : {}),
  };
}

/** The story id and meta of a panel request, checked (a bad one throws with status 400). */
function checkedStory(story: string, meta: StoryMeta | null): StoryMeta {
  if (!STORY_ID_RE.test(String(story || '')) || !meta) {
    throw badRequest('bad story');
  }
  return meta;
}

const isGithubPr = (meta: StoryMeta) =>
  REPO_RE.test(String(meta.repo || '')) && Number(meta.number) > 0;

/** The first chapter a rebuild re-tells (1 is a whole rebuild), checked against the story's chapters. */
function checkedFrom({ mode, from_step, chapters }: RebuildRequest): number {
  if (!REBUILD_MODES.includes(mode)) {
    throw badRequest(`mode is one of ${REBUILD_MODES.join(', ')}`);
  }
  const from = mode === 'rebuild_from' ? Number(from_step) : 1;
  if (!Number.isInteger(from) || from < 1 || from > Number(chapters)) {
    throw badRequest(`from_step is a chapter of the story, 1 to ${chapters}`);
  }
  return from;
}

/** A rebuild checked: where it re-tells from, and whether the story is a PR's. */
export interface CheckedRebuild {
  from: number;
  github: boolean;
  key: string;
}

/** Checks a rebuild request (a bad story, mode, step or PR throws with status 400) and says where its request is kept. */
export function checkedRebuild(request: RebuildRequest): CheckedRebuild {
  const meta = checkedStory(request.story, request.meta);
  const from = checkedFrom(request);
  const github = meta.kind === 'github';
  if (github && !isGithubPr(meta)) {
    throw badRequest("the story doesn't say which PR it is");
  }
  const key = github
    ? prKey(meta.repo as string, Number(meta.number))
    : storyBuildKey(request.story);
  return { from, github, key };
}

const guidanceOf = (guidance: unknown): string =>
  typeof guidance === 'string' ? guidance.trim().slice(0, MAX_GUIDANCE) : '';

/** Which PR, or which local story, a rebuild is of. */
function placeOf(meta: StoryMeta, github: boolean) {
  if (github) {
    const number = Number(meta.number);
    return { repo: meta.repo, number, url: prUrl(meta.repo as string, number) };
  }
  return { repo: storyRepo(meta), number: null, url: null };
}

/** The request a checked rebuild makes; `id` is the pending request's it takes over, if any. */
export function rebuildRecord(
  request: RebuildRequest,
  { from, github }: CheckedRebuild,
  id: string,
): Build {
  const { story, story_dir = null } = request;
  const meta = request.meta as StoryMeta;
  const note = guidanceOf(request.guidance);
  return {
    id,
    ...placeOf(meta, github),
    requested_at: requestedAtOf(request.requested_at),
    status: 'pending',
    mode: from > 1 ? 'rebuild_from' : 'rebuild',
    story,
    kind: github ? 'github' : 'local',
    ...(from > 1 ? { from_step: from } : {}),
    ...(note ? { guidance: note } : {}),
    told_from: meta.head_oid || null,
    story_dir,
    ...(github ? {} : { local: localOf(story, meta) }),
  };
}

/** Checks a local story's update request (a bad story, or one that doesn't say what it was told over, throws with status 400): the commit it was told over. */
export function checkedStoryUpdate({ story, meta }: StoryUpdateRequest): string {
  const checked = checkedStory(story, meta);
  const told = checked.told_head_oid;
  if (checked.kind !== 'local' || !told || !SHA_RE.test(told)) {
    throw badRequest("the story doesn't say which commits it was told over");
  }
  return told;
}

/** The request a checked local story update makes; `id` is the pending request's it takes over, if any. */
export function storyUpdateRecord(request: StoryUpdateRequest, told: string, id: string): Build {
  const { story, since, story_dir = null } = request;
  const meta = request.meta as StoryMeta;
  return {
    id,
    repo: storyRepo(meta),
    number: null,
    url: null,
    requested_at: requestedAtOf(request.requested_at),
    status: 'pending',
    mode: 'update',
    story,
    kind: 'local',
    base_sha: told,
    since_sha: since?.since_sha || told,
    since_source: since?.since_sha ? since.source || 'story' : 'story',
    reads: readsOf(since?.read),
    story_dir,
    local: localOf(story, meta),
  };
}

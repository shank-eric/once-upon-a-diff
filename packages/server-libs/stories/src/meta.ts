/*
 * What a story folder is: whether it is one (chapters.json and meta.json),
 * what it's a story of (readMeta), and its version, which the pages poll to
 * redraw when a file changes.
 */
import { stateKeyForPr } from '@once-upon-a-diff/terms/ids';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { readJsonCached } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import type { LocalMoved, Prefs } from '@once-upon-a-diff/contracts/types';
import { readStoredPr } from '@once-upon-a-diff/foundation/gh';
import { repoOfCheckout, repoOfCheckoutKnown } from '@once-upon-a-diff/foundation/repos';
import type { StoryMeta } from './types.ts';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { chapterKeyOf } from '@once-upon-a-diff/terms/chapters';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { inCheckout, recordKind, recordedKind } from './placement.ts';

/** A file's modification time in ms, or 0 when it's missing. */
function modifiedAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export const isStoryDir = (dir: string): boolean =>
  existsSync(path.join(dir, 'chapters.json')) && existsSync(path.join(dir, 'meta.json'));

export { checkedMeta, isCardId, isSafeRef } from './meta-check.ts';
import { checkedMeta } from './meta-check.ts';

/**
 * Why a story is not to be served, or null. Its meta.json is checked (checkedMeta), and for a folder in a checkout its
 * `kind` must be the one recorded when the story was made (placement.ts recordKind): a story made before the record is
 * taken as it is the first time it is seen, and that is the kind recorded.
 */
export function refusalOf(home: string, id: string, dir: string): string | null {
  if (!inCheckout(dir, home)) {
    return null; // the bridge's own folder (<home>/<id>, told by its path, not its name): no branch writes there
  }
  const { meta, problem } = checkedMeta(
    dir,
    readJsonCached<Partial<StoryMeta>>(path.join(dir, 'meta.json'), {}),
    home,
  );
  if (problem) {
    return problem;
  }
  const recorded = recordedKind(home, id);
  if (recorded && recorded !== meta.kind) {
    return `kind ${meta.kind} is not the ${recorded} this story was made as`;
  }
  if (!recorded) {
    recordKind(home, id, meta.kind);
  }
  return null;
}

/** The one test of a folder the readers serve: a story id, a story folder, and not refused. */
export const isServableStoryDir = (home: string, id: string, dir: string): boolean =>
  STORY_ID_RE.test(id) && isStoryDir(dir) && !refusalOf(home, id, dir);

/** The key of the chapter at 1-based `step` in the story's chapters.json, or null when the story or the chapter can't be read. */
export function chapterKeyAt(dir: string, step: number): string | null {
  const plan = readJsonCached<{ chapters?: unknown[] }>(path.join(dir, 'chapters.json'), {}) || {};
  const chapter = Array.isArray(plan.chapters) ? plan.chapters[step - 1] : null;
  return chapter && typeof chapter === 'object'
    ? chapterKeyOf(chapter as { key?: unknown; title?: unknown }) || null
    : null;
}

/** What a story folder is about, from its meta.json (checked: see checkedMeta): {kind, repo, number, title, url, head_oid, ...}. */
export function readMeta(dir: string): StoryMeta & { title: string } {
  const raw = readJsonCached<Partial<StoryMeta>>(path.join(dir, 'meta.json'), {}) || {};
  const plan = readJsonCached<{ title?: string }>(path.join(dir, 'chapters.json'), {}) || {};
  const out: StoryMeta = checkedMeta(dir, raw).meta;
  if (out.kind === 'github' && out.repo && out.number && !out.url) {
    out.url = prUrl(out.repo, out.number);
  }
  out.title = plan.title || out.title || out.pr_title || path.basename(dir);
  return out as StoryMeta & { title: string };
}

export function storyVersion(dir: string): string {
  const files = ['chapters.json', 'file-map.json', 'meta.json', 'local.diff'];
  return String(Math.max(...files.map((name) => modifiedAt(path.join(dir, name)))));
}

/**
 * A local story's version also says whether whitespace is hidden and which diff view is on, so a page
 * that polls it redraws when a setting changes in another tab, and where a pinned story's branch has moved to,
 * so the page draws its "branch moved" notice.
 */
export const localVersion = (
  dir: string,
  prefs: Prefs | null,
  moved: LocalMoved | null = null,
): string =>
  storyVersion(dir) +
  (prefs && prefs.hideWhitespace ? '-w' : '') +
  (prefs && prefs.diffView === 'split' ? '-s' : '') +
  (moved ? `-m${shortSha(moved.head_oid)}${shortSha(moved.base_oid)}` : '');

/**
 * The login of a PR story's author: from its meta.json (`pr_author`, written when it was published), else from the
 * pr.json beside the story or in the once-upon folder it was published from (a story made before meta.json kept it).
 * Null when none says.
 */
export function prAuthorOf(dir: string, meta: StoryMeta): string | null {
  if (meta.pr_author) {
    return meta.pr_author;
  }
  for (const folder of [dir, meta.source]) {
    if (folder) {
      const author = readStoredPr(folder)?.author;
      if (author) {
        return author;
      }
    }
  }
  return null;
}

/** The story's meta.json as it is on disk (nothing filled in), or {} when it is missing or not JSON. */
export const readStoredMeta = (dir: string): StoryMeta =>
  readJsonCached<StoryMeta>(path.join(dir, 'meta.json'), {} as StoryMeta) as StoryMeta;

/**
 * A story's repo: a PR story's own, or a local story's checkout's origin (asked of git when the config can't say).
 * `known` is for a board build: it never runs git on the loop, and a checkout git hasn't answered for yet is null until
 * the look off the loop lands. `repoOf` is the caller's own answer for a checkout (a build's, sent from the main thread).
 */
export function storyRepo(
  meta: StoryMeta | null | undefined,
  {
    known = false,
    repoOf,
  }: { known?: boolean; repoOf?: (dir: string | null | undefined) => string | null } = {},
): string | null {
  if (!meta) {
    return null;
  }
  if (meta.kind === 'local') {
    if (meta.repo) {
      return meta.repo;
    }
    if (repoOf) {
      return repoOf(meta.repo_path);
    }
    return known ? repoOfCheckoutKnown(meta.repo_path) : repoOfCheckout(meta.repo_path);
  }
  return meta.repo || null;
}

/** Where a story's reads, marks and drafts live: a PR story's own key, so every story of the PR shares them, else its id. */
export const stateKeyOf = (id: string, meta: StoryMeta | null | undefined): string =>
  meta && meta.kind === 'github' && meta.repo && meta.number
    ? stateKeyForPr(meta.repo, meta.number)
    : id;

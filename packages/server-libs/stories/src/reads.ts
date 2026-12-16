/**
 * What the reviewer has read: one record per chapter, with the commit that was
 * current when they read it. The panel reports a read when they leave a chapter
 * they spent real time on (READ_MS in terms/timing.ts, counted only while the tab is
 * showing), or when they've marked all its files viewed. A chapter whose files
 * were all Viewed already when the panel opened, with no record here, counts
 * too (reason 'inferred'): they reviewed it before reads were tracked.
 *
 *   <home>/state/<key>/read.json   {<chapter key>: {head_sha, story_head, at, reason, title, step}}
 *
 * <key> is the PR (pr-<owner>-<repo>-<N>, as drafts.json uses), so a
 * re-rendered or regenerated story keeps them, or a local story's id.
 *   head_sha    the PR's head when they read it (from the panel, else gh), or a local story's head commit
 *   story_head  the commit the story was told from at the time; the same as head_sha unless the story was out of date
 *
 * A chapter's key is its `key` in chapters.json, else its title without the
 * "Chapter N:" prefix, so putting a new chapter first doesn't change the
 * others' keys.
 *
 * sinceOf() works out where a story update should start: the story head they
 * read the earliest chapter at, ignoring reads made before they read the newest
 * "Since you read it" chapter (that chapter caught them up), and falling back
 * to the commit the story was told from.
 */
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import { readJsonCached, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { chapterKeyOf } from '@once-upon-a-diff/terms/chapters';
import { SHA_RE } from '@once-upon-a-diff/terms/text';
import type { Chapter, DiffFile } from '@once-upon-a-diff/contracts/types';

/** One chapter's read, in read.json. */
export interface ReadRecord {
  head_sha: string | null;
  story_head: string | null;
  /** a local story's base commit (the merge-base) when it was read, so a rebase onto a moved main can be told from a change */
  base_sha?: string;
  at: string;
  reason: string;
  title: string;
  step: number | null;
  seconds?: number;
  retired_at?: string;
}

/** read.json: each chapter's read, by its key. */
export type Reads = Record<string, ReadRecord>;

/** Where an update should start (sinceOf). */
export interface Since {
  since_sha: string | null;
  source: 'read' | 'story' | null;
  chapter: string | null;
  at: string | null;
  read: { chapter: string; title: string; sha: string | null; at: string }[];
}

/** time: they stayed on it; viewed: they ticked its last file; inferred: its files were all Viewed already when the panel opened (a review before read tracking, or with the panel closed) */
const READ_REASONS = ['time', 'viewed', 'inferred'];

const READS = 'read.json';
const file = (home: string, key: string) => stateFile(home, key, READS);
export function readReads(home: string, key: string): Reads {
  const reads = readJsonCached<Reads>(file(home, key), {});
  return reads && typeof reads === 'object' && !Array.isArray(reads) ? reads : {};
}

const shaOrNull = (sha: string | null | undefined) =>
  SHA_RE.test(String(sha || '')) ? (sha as string) : null;

const stepOf = (step: number | string | null = null) =>
  Number.isFinite(+(step as number)) ? Math.trunc(+(step as number)) : null;

const secondsOf = (seconds: number | string | null | undefined) =>
  Number.isFinite(+(seconds as number)) && seconds !== null
    ? { seconds: Math.round(+(seconds as number)) }
    : {};

interface ReadInput {
  head_sha?: string | null;
  story_head?: string | null;
  base_sha?: string | null;
  reason?: string;
  title?: string | null;
  step?: number | string | null;
  seconds?: number | string | null;
}

function readRecordOf(input: ReadInput): ReadRecord {
  const { head_sha, story_head, base_sha, reason = 'time', title, step, seconds } = input;
  return {
    head_sha: shaOrNull(head_sha),
    story_head: shaOrNull(story_head),
    ...(shaOrNull(base_sha) ? { base_sha: base_sha as string } : {}),
    at: new Date().toISOString(),
    reason: READ_REASONS.includes(reason) ? reason : 'time',
    title: String(title || '').slice(0, 300),
    step: stepOf(step),
    ...secondsOf(seconds),
  };
}

/** Record (or refresh) one chapter's read. A later read of the same chapter replaces the earlier one. */
export function noteRead(
  home: string,
  key: string,
  chapter: string,
  input: ReadInput = {},
): ReadRecord {
  const all = readReads(home, key);
  all[chapter] = readRecordOf(input);
  writeJsonAtomic(stateFileToWrite(home, key, READS), all);
  return all[chapter];
}

/**
 * Sets aside the reads of these chapter keys, which a rebuild re-told: each moves to "<key> (before the rebuild)", so
 * the chapter counts as unread and the record stays in read.json. Returns how many moved.
 */
export function retireReads(home: string, key: string, chapterKeys: string[]): number {
  const all = readReads(home, key);
  const moving = chapterKeys.filter((chapter) => all[chapter]);
  for (const chapter of moving) {
    all[`${chapter} (before the rebuild)`] = {
      ...all[chapter],
      retired_at: new Date().toISOString(),
    };
    delete all[chapter];
  }
  if (moving.length) {
    writeJsonAtomic(stateFileToWrite(home, key, READS), all);
  }
  return moving.length;
}

/** The commit a read stands for: what the story told them (story_head), else the PR head they saw. */
export const readSha = (read: Partial<ReadRecord> | null | undefined): string | null =>
  (read && (read.story_head || read.head_sha)) || null;

type ChangedFile = Pick<DiffFile, 'kind'> & { hunks: { oldStart: number; oldLines: number }[] };

const touchesLine = (file: ChangedFile, line: number) =>
  file.kind === 'deleted' ||
  file.kind === 'renamed' ||
  file.hunks.some(
    (hunk) => line >= hunk.oldStart && line < hunk.oldStart + Math.max(hunk.oldLines, 1),
  );

type StaleComment = { step: number; index: number; path: string; line: number; since: string };

function staleCommentsOf(
  chapter: Chapter,
  diff: Map<string, ChangedFile>,
  step: number,
  since: string,
): StaleComment[] {
  const stale: StaleComment[] = [];
  (chapter.comments || []).forEach((comment, index) => {
    const file = comment.path && Number(comment.line) > 0 ? diff.get(comment.path) : null;
    const line = Number(comment.line);
    if (file && touchesLine(file, line)) {
      stale.push({ step, index, path: comment.path, line, since });
    }
  });
  return stale;
}

/**
 * Since they read them: the chapters (other than "Since you read it" ones) whose files changed after the commit they
 * read them at, and the drafted comments whose line changed. `changes` is Map(sha -> changesSince(meta, sha)).
 * A comment counts when its line falls in a changed hunk's old side (git's 3 lines of context give some slack),
 * or its file was deleted or renamed.
 */
export function changedSinceRead(
  chapters: Chapter[] | null | undefined,
  reads: Reads | null | undefined,
  changes: Map<string, Map<string, ChangedFile> | null>,
  storyHead: string | null | undefined,
) {
  const changed: { step: number; chapter: string; since: string; files: string[] }[] = [];
  const stale: StaleComment[] = [];
  (chapters || []).forEach((chapter, i) => {
    if (chapter.since) {
      return;
    }
    const key = chapter.key || chapterKeyOf(chapter);
    const sha = readSha(reads && reads[key]);
    const diff = sha && sha !== storyHead ? changes.get(sha) : null;
    if (!diff || !diff.size) {
      return;
    }
    const files = (chapter.files || []).map((file) => file.rel).filter((rel) => diff.has(rel));
    if (files.length) {
      changed.push({ step: i + 1, chapter: key, since: sha as string, files });
    }
    stale.push(...staleCommentsOf(chapter, diff, i + 1, sha as string));
  });
  return { changed, stale_comments: stale };
}

/**
 * Where an update should start: from read.json, the story's chapters as stories.load gives them, and the commit the
 * story was told from.
 */
export function sinceOf(
  reads: Reads | null | undefined,
  chapters: Pick<Chapter, 'key' | 'title' | 'since'>[] | null | undefined,
  fallback: string | null | undefined = null,
): Since {
  const keys = new Map(
    (chapters || []).map((chapter) => [chapter.key || chapterKeyOf(chapter), chapter]),
  );
  const entries = Object.entries(reads || {})
    .filter(
      ([k, read]) => keys.has(k) && read && readSha(read) && Number.isFinite(Date.parse(read.at)),
    )
    .map(([k, read]) => ({
      chapter: k,
      title: read.title || keys.get(k)!.title || k,
      sha: readSha(read),
      at: read.at,
      addendum: !!keys.get(k)!.since,
    }));
  // reading the newest "Since you read it" chapter caught them up to its commit, so older reads don't count
  const cutoff = Math.max(
    0,
    ...entries.filter((read) => read.addendum).map((read) => Date.parse(read.at)),
  );
  const counted = entries
    .filter((read) => Date.parse(read.at) >= cutoff)
    .sort((first, second) => Date.parse(first.at) - Date.parse(second.at));
  const list = entries.map(({ addendum, ...rest }) => rest);
  if (counted.length) {
    return {
      since_sha: counted[0].sha,
      source: 'read',
      chapter: counted[0].chapter,
      at: counted[0].at,
      read: list,
    };
  }
  const fallbackSha = SHA_RE.test(String(fallback || '')) ? (fallback as string) : null;
  return {
    since_sha: fallbackSha,
    source: fallbackSha ? 'story' : null,
    chapter: null,
    at: null,
    read: list,
  };
}

/*
 * The story and its diff: chapters, files and hunks, a local story (commits, notes), the pull request and push views,
 * and what a story page is sent (StoryData). Types only: nothing here runs.
 */

import type { Side } from '@once-upon-a-diff/terms/line-refs';

/** Lines on one side of a file's diff. */
export interface LineSpan {
  side: Side;
  start: number;
  end: number;
}

/** A chapter's pointer at some of a file's lines, and what they show. */
export interface ChapterLines extends LineSpan {
  label: string;
  /** the ref this span is of has moved (ChapterRef.moved) */
  moved?: boolean;
}

/**
 * A place in a story's diff that its text can link to: a chapter's `refs` entry. The narrative links to it as
 * `[text](ref:<id>)`. `id` is the author's, unique in the chapter that holds it. With `start` it is a line range on
 * `side` (R, the new lines, by default); without, it is the file.
 */
export interface ChapterRef {
  id: string;
  path: string;
  /** no lines: the link goes to the file */
  side?: Side;
  start?: number;
  end?: number;
  label?: string;
  /** made from a hunk id in the chapter's `hunks` (hunk-ids.ts): the chapter named the hunk, so it counts as linked */
  hunk?: boolean;
  /** set when the story is served, never stored: the line text the story was told over is not what the diff has at the ref's lines now, so the link may point at the wrong lines (anchors.ts) */
  moved?: boolean;
}

/** A file a chapter tells. partial: it tells some of it (note says which), and a later chapter more. */
export interface ChapterFile {
  rel: string;
  partial: boolean;
  note: string | null;
  /** this chapter tells all of the file's hunks */
  whole?: boolean;
  /** derived by the bridge from the chapter's `refs` on this file: the lines this chapter shows of it */
  lines?: ChapterLines[];
}

/** A comment the story drafted for the reviewer to post (or not). */
export interface DraftComment {
  path: string;
  line: number;
  body: string;
  /** on a removed line */
  side?: 'L';
  /** a rebuild kept it from the earlier telling, and its line is still in the diff */
  carried?: boolean;
  /** a rebuild kept it, but its line isn't in the diff any more */
  unmapped?: boolean;
}

/** A "Since you read it" chapter's commits: from..to. */
export interface SinceRange {
  from: string;
  to: string;
  commits: number | null;
}

/**
 * A screenshot a local story's chapter shows beside its text (`Chapter.shots`): a PNG kept in the story's folder, shots/<file>.
 * `source` says what the screen ran on, so a reader never takes mocked data for a live stack.
 */
export interface ChapterShot {
  id: string;
  /** the PNG's name in the story folder's shots/ (stories/src/story-shots.ts `SHOT_NAME`) */
  file: string;
  caption: string;
  source: 'mocks' | 'local-stack';
  /** the page the screen is of, on the app that was shot */
  url?: string;
  /** ids of the chapter's refs that this screen shows */
  refs?: string[];
  width: number;
  height: number;
  /** the head commit the screen was shot at */
  at?: string;
}

/** What GET .../shots/:name answers: the PNG, as base64 (the page's calls carry JSON and its Authorization header cannot ride an img). */
export interface ShotData {
  mime: 'image/png';
  data: string;
}

export interface Chapter {
  /** what read.json records a read under; the bridge assigns it when a chapter is published without one */
  key: string;
  title: string;
  headline: string;
  scenario: string;
  summary: string;
  narrative: string;
  files: ChapterFile[];
  /** the places the narrative links to (`[text](ref:<id>)`), each on a file the chapter lists */
  refs: ChapterRef[];
  comments: DraftComment[];
  since?: SinceRange;
  /** screens of what the chapter's code builds, a local story's only */
  shots?: ChapterShot[];
  /** the last chapter the bridge adds for files no chapter places */
  auto?: boolean;
  /** derived by the bridge, never in chapters.json: a published chapter with no narrative yet, which is still being written */
  unwritten?: boolean;
  /** derived by the bridge: the chapter was first published without its text, so a Viewed tick made meanwhile is not a read */
  skeleton?: boolean;
}

/** A changed hunk no chapter points at, as a line reference (`path:40-58`). */
interface UncoveredHunk extends LineSpan {
  ref: string;
}

export interface UncoveredFile {
  rel: string;
  hunks: UncoveredHunk[];
}

interface DiffStats {
  added: number;
  removed: number;
}

/** A hunk of a unified diff; lines keep their '+', '-', ' ' or '\\' prefix. */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: string[];
}

/** A file of a unified diff (the bridge's util/diff.ts parses them). */
export interface DiffFile {
  rel: string;
  kind: 'modified' | 'created' | 'deleted' | 'renamed';
  stats: DiffStats;
  hunks: DiffHunk[];
  renamed_from?: string;
  binary?: boolean;
  /** a binary file's before and after blob ids (the index line, 7 characters each), so its change is known with no +/- lines */
  blobs?: string;
  /** a hash of the file's diff text, so a Viewed mark knows when the file changed again */
  hash?: string;
}

/** A file of a local story's diff as the local page draws it, with whether it's Viewed. */
export interface LocalFile {
  rel: string;
  sha: string;
  kind: DiffFile['kind'];
  stats: DiffStats;
  hunks: DiffHunk[];
  renamed_from: string | null;
  binary: boolean;
  hash?: string | null;
  /** Hide whitespace is on and the file's changes are all whitespace */
  whitespace_only: boolean;
  viewed: boolean;
  /** it was Viewed, then changed again */
  viewed_changed: boolean;
}

/** A line note on a local story (notes.json), on its way to being a fix-before-push note. */
export interface LocalNote {
  id: string;
  at: string;
  path: string;
  side: Side;
  line: number;
  body: string;
  done?: boolean;
  /** the drafted comment it came from (Add to fix before push) */
  draft?: string;
  chapter?: number;
  sent?: { request: string; to: string | null; at: string } | null;
  fixed?: { request: string; sha: string; by?: string | null; at: string } | null;
  returned?: { request: string; sha?: string | null; why?: string | null; at: string } | null;
  updated_at?: string;
}

export interface LocalCommit {
  sha: string;
  at: string;
  subject: string;
}

/*
 * The story and its diff: chapters, files and hunks, a local story (commits, notes), the pull request and push views,
 * and what a story page is sent (StoryData). Types only: nothing here runs.
 */

import type { StoryKind } from '../files/story-kinds.ts';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { StoryParts } from '@once-upon-a-diff/terms/parts';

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

/** A file of the diff, and its sha256 (GitHub's #diff-<sha> anchors). */
interface StoryFile {
  rel: string;
  sha: string;
}

/** A changed hunk no chapter points at, as a line reference (`path:40-58`). */
interface UncoveredHunk extends LineSpan {
  ref: string;
}

export interface UncoveredFile {
  rel: string;
  hunks: UncoveredHunk[];
}

interface StoryPr {
  repo: string | null;
  number: number | null;
  title: string;
  url: string | null;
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

/** How the local page lays out a diff. */
export type DiffView = 'unified' | 'split';

/** What a local story adds: the diff and the bridge's state for it. */
export interface LocalStory {
  hide_whitespace: boolean;
  diff_view: DiffView;
  repo: string;
  base: string;
  head: string;
  /** null until the bridge has made the diff */
  base_oid: string | null;
  head_oid: string | null;
  branch: string | null;
  commits: LocalCommit[];
  files: LocalFile[];
  notes: LocalNote[];
  /** Approve was clicked for this head and nothing has moved it since; null otherwise */
  approved: { at: string; head_oid: string; via?: 'push' } | null;
  /** a story pinned to a branch (not HEAD) whose branch or base has moved since it was told: the current commit of each ref that did, else null; null when nothing moved */
  moved: LocalMoved | null;
  /** what changed on the branch after it was approved, when the approval lapsed and the commits could be compared; absent otherwise */
  lapse?: LocalLapse;
  /**
   * a storyless review (a by-folder story: no story was told, the diff by folder). It has no Approve: seeing the diff and
   * clicking Create pull request is the approval
   */
  storyless: boolean;
}

/** One commit the branch gained, lost or changed since the approval (`was`: the approved commit, for an edited or reordered one). */
export interface LocalLapseChange {
  kind: 'added' | 'dropped' | 'edited' | 'reordered';
  /** the current commit (the approved one for a dropped commit) */
  sha: string;
  subject: string;
  was?: string;
}

/** Why a lapsed approval lapsed: the commits that differ between the approved ones and the branch at `tip`, at most 30, and how many more there were. */
export interface LocalLapse {
  at: string;
  tip: string;
  changes: LocalLapseChange[];
  more?: number;
}

/** Where a pinned local story's refs point now, for the ones that moved since it was told (the others are null). */
export interface LocalMoved {
  base_oid: string | null;
  head_oid: string | null;
}

/** The PR title and body a session handed over for a local story's branch (`once-upon pr-draft`). */
export interface PrDraft {
  title: string;
  body: string;
  /** the branch the PR goes into, when the session named one */
  base: string | null;
  at: string;
}

/**
 * Where a local story's branch stands on GitHub, for the page's Create pull request button (GET .../pr):
 * missing (not pushed yet), same (GitHub has this commit), ahead (new commits to push), behind (GitHub's copy
 * has commits this checkout lacks and has none of its own: pull, never push), diverged (each side has commits the other lacks, a rewrite) or unreachable (ls-remote failed).
 */
type PrRemoteState = 'missing' | 'same' | 'ahead' | 'behind' | 'diverged' | 'unreachable';

export interface PrView {
  /** owner/name, from the checkout's origin; null when origin isn't on GitHub */
  repo: string | null;
  /** the story's branch; null on a detached HEAD */
  branch: string | null;
  /** the branch the PR goes into: the draft's, else the story's base when it names one, else origin's default */
  base: string;
  /** the branch's commit now */
  head_sha: string | null;
  remote: { state: PrRemoteState; sha: string | null; error?: string };
  /** what a push sends, newest first */
  to_push: LocalCommit[];
  draft: PrDraft | null;
  /** the branch's open PR, when gh found one (`created_at`: when it was opened, when gh said) */
  pull: { number: number; url: string; created_at?: string } | null;
}

/** POST .../pr {action: 'push'}: git's own lines, and the view after it. */
export interface PrPushAnswer {
  output: string;
  view: PrView;
}

/** A story as the panel takes it (GET /api/stories/<id>). */
export interface StoryData {
  id: string;
  kind: StoryKind;
  version: string;
  pr: StoryPr;
  title: string;
  overview: string;
  summary: string;
  plan: string;
  /** the places the overview, summary and plan link to (`[text](ref:<id>)`), on any file of the story */
  overview_refs?: ChapterRef[];
  files: StoryFile[];
  chapters: Chapter[];
  /** the repo's parts and the ones each chapter touches (domain/parts.ts), when the repo has a parts file; the panel draws them as a strip (absent: no strip) */
  parts?: StoryParts;
  uncovered_hunks: UncoveredFile[];
  /** how many places the story tells thinly: a file told whole past 300 changed lines, or a 60+ line hunk whose refs touch under a tenth of it */
  thin_hunks?: number;
  /** the step to open on when nothing is saved */
  start?: number;
  local?: LocalStory;
  /** the page was opened with the story's read-only key (a read-only link): it can't push, so Create pull request says where to open the story */
  read_only?: boolean;
}

/** A story's Approve (POST .../approve): when it was, and for which commit; null when it isn't approved. */
export interface ApprovalAnswer {
  approved: { at: string; head_oid: string; via?: 'push' } | null;
}

/** The question's note on a fix-before-push note, as POST .../notes answers: the note with its state. */
export type NoteAnswer = LocalNote & { state?: string };

/** POST .../notes/<id> answers with the changed note, or the id of a deleted one. */
export type NoteUpdateAnswer = NoteAnswer | { deleted: string };

/** POST .../lines: the file's lines at the story's head (a `\r` stays on a line, as in the diff). */
export interface FileLines {
  lines: string[];
}

/**
 * GET .../since: a local story's own change as it was when the reviewer read it against now, per file, with main's new
 * commits left out. Not available (with the `git range-diff` command to run by hand) when the branch no longer replays cleanly.
 */
export interface SinceReadView {
  available: boolean;
  reason: string | null;
  from: string | null;
  to: string | null;
  command: string | null;
  files: LocalFile[];
}

/** POST .../viewed. */
export interface ViewedAnswer {
  path: string;
  viewed: boolean;
}

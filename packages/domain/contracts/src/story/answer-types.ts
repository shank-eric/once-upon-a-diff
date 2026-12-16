import type {
  ChapterRef,
  Chapter,
  UncoveredFile,
  LocalFile,
  LocalNote,
  LocalCommit,
} from './types.ts';
import type { StoryKind } from '../files/story-kinds.ts';
import type { StoryParts } from '@once-upon-a-diff/terms/parts';

/** A file of the diff, and its sha256 (GitHub's #diff-<sha> anchors). */
interface StoryFile {
  rel: string;
  sha: string;
}

interface StoryPr {
  repo: string | null;
  number: number | null;
  title: string;
  url: string | null;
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

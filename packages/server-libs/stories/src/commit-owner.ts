/* The commit a hunk part belongs to (commit-hunks.ts), and how a chapter names its commit. Apart so hunk-ids.ts can read it. */
import type { Side } from '@once-upon-a-diff/terms/line-refs';

/** One commit's share of a hunk: commit is its 1-based number (oldest first), start-end the lines it made, on `side`. */
export interface HunkOwner {
  commit: number;
  sha: string;
  side: Side;
  start: number;
  end: number;
}

/** hunk id -> the commits that made it, oldest first. A hunk no commit is found for is absent. */
export type HunkOwners = Map<string, HunkOwner[]>;

/** Whether a chapter's `commit` (a 1-based number, or a sha prefix of 7+ characters) names the commit an owner part is of. */
export function isCommitOf(commit: unknown, owner: Pick<HunkOwner, 'commit' | 'sha'>): boolean {
  if (typeof commit === 'number' || (typeof commit === 'string' && /^\d{1,3}$/.test(commit))) {
    return Number(commit) === owner.commit;
  }
  return typeof commit === 'string' && commit.length >= 7 && owner.sha.startsWith(commit);
}

/** The chapter's commit as written in chapters.json, or undefined (a chapter that is not one commit's). */
export const commitOfChapter = (chapter: { commit?: unknown }): string | number | undefined =>
  typeof chapter.commit === 'number' || typeof chapter.commit === 'string'
    ? chapter.commit
    : undefined;

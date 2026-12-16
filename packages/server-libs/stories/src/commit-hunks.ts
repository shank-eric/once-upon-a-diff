/*
 * Which commit made each hunk, for a story whose chapters are commits (a chapter says `"commit": 2`, or a sha).
 *
 * The story's hunks (hunk-ids.ts) are the final diff's. Each commit's own diff (`git diff -M -U0 <parent> <sha>`, read by
 * the adapters) says what it added and removed; its added lines are carried forward through the later commits' diffs
 * (shifted past what they insert or remove, dropped where a later commit rewrote them) to the final diff, where the
 * line belongs to the last commit that wrote it. A hunk that only removes lines is owned by the commit whose diff
 * removed them, found by carrying the base's lines forward the same way. A hunk is owned in part by every commit that
 * wrote some of its lines, so a file changed by two commits is told in both chapters, each over its own lines.
 *
 * Pure: it reads parsed diffs. A hunk with both added and removed lines is owned by the commits that added its lines.
 */
import type { DiffFile, DiffHunk } from '@once-upon-a-diff/contracts/types';
import { hunkIdsOf } from './hunk-ids.ts';
import type { HunkOwner, HunkOwners } from './commit-owner.ts';
export type { HunkOwner, HunkOwners };
export { commitProblems } from './commit-problems.ts';

/** One commit's own diff (-U0). */
export interface CommitDiff {
  sha: string;
  diff: Map<string, DiffFile>;
}

/** The line `line` becomes after a -U0 diff's hunks of its file, or null when the diff removed or rewrote it. */
function shifted(hunks: DiffHunk[], line: number): number | null {
  let delta = 0;
  for (const hunk of hunks) {
    if (hunk.oldLines === 0) {
      // an insertion after line oldStart
      if (hunk.oldStart < line) {
        delta += hunk.newLines;
      }
      continue;
    }
    const last = hunk.oldStart + hunk.oldLines - 1;
    if (last < line) {
      delta += hunk.newLines - hunk.oldLines;
    } else if (hunk.oldStart <= line) {
      return null;
    }
  }
  return line + delta;
}

/** The file of a commit's diff that `rel` (its name before the commit) is, with the name it has after. */
function through(diff: Map<string, DiffFile>, rel: string): { rel: string; hunks: DiffHunk[] } {
  for (const file of diff.values()) {
    if (file.renamed_from === rel || (file.rel === rel && !file.renamed_from)) {
      return { rel: file.rel, hunks: file.hunks };
    }
  }
  return { rel, hunks: [] };
}

/** Carries lines of `rel` through the commits after `from`; returns [final rel, final line] or null when one rewrote it. */
function carried(
  commits: CommitDiff[],
  from: number,
  rel: string,
  line: number,
): [string, number] | null {
  let spot: [string, number] = [rel, line];
  for (let next = from; next < commits.length; next++) {
    const step = through(commits[next].diff, spot[0]);
    const moved = shifted(step.hunks, spot[1]);
    if (moved === null) {
      return null;
    }
    spot = [step.rel, moved];
  }
  return spot;
}

/** The commit (index) that removed base line `line` of `rel`, carrying it forward from the base; -1 when none did. */
function removedBy(commits: CommitDiff[], rel: string, line: number): number {
  let spot: [string, number] = [rel, line];
  for (let index = 0; index < commits.length; index++) {
    const step = through(commits[index].diff, spot[0]);
    const moved = shifted(step.hunks, spot[1]);
    if (moved === null) {
      return index;
    }
    spot = [step.rel, moved];
  }
  return -1;
}

/** The added lines of a hunk (new side numbers) and its removed lines (old side numbers). */
function changedLinesOf(hunk: DiffHunk): { added: number[]; removed: number[] } {
  const added: number[] = [];
  const removed: number[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const line of hunk.lines) {
    if (line.startsWith('+')) {
      added.push(newLine++);
    } else if (line.startsWith('-')) {
      removed.push(oldLine++);
    } else if (line.startsWith(' ')) {
      oldLine++;
      newLine++;
    }
  }
  return { added, removed };
}

/** A commit's added lines in the final diff's coordinates: `path\0line` -> the commit's index. */
function writtenLines(commits: CommitDiff[]): Map<string, number> {
  const written = new Map<string, number>();
  commits.forEach((commit, index) => {
    for (const file of commit.diff.values()) {
      for (const hunk of file.hunks) {
        for (const line of changedLinesOf(hunk).added) {
          const end = carried(commits, index + 1, file.rel, line);
          if (end) {
            written.set(`${end[0]}\0${end[1]}`, index);
          }
        }
      }
    }
  });
  return written;
}

/** A hunk's lines grouped by the commit (index) that made them, per `whoMade(line)`. */
function groupedByCommit(nums: number[], whoMade: (line: number) => number | undefined) {
  const byCommit = new Map<number, number[]>();
  for (const line of nums) {
    const index = whoMade(line);
    if (index !== undefined && index >= 0) {
      byCommit.set(index, [...(byCommit.get(index) || []), line]);
    }
  }
  return byCommit;
}

/** Who made each hunk of the final diff, by hunk id. */
export function hunkOwners(commits: CommitDiff[], diff: Map<string, DiffFile>): HunkOwners {
  const written = writtenLines(commits);
  const owners: HunkOwners = new Map();
  for (const entry of hunkIdsOf(diff)) {
    const lines = changedLinesOf(entry.hunk);
    const base = diff.get(entry.rel)?.renamed_from || entry.rel;
    const byCommit =
      entry.side === 'R'
        ? groupedByCommit(lines.added, (line) => written.get(`${entry.rel}\0${line}`))
        : groupedByCommit(lines.removed, (line) => removedBy(commits, base, line));
    const parts = [...byCommit.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([index, nums]) => ({
        commit: index + 1,
        sha: commits[index].sha,
        side: entry.side,
        start: Math.min(...nums),
        end: Math.max(...nums),
      }));
    if (parts.length) {
      owners.set(entry.id, parts);
    }
  }
  return owners;
}

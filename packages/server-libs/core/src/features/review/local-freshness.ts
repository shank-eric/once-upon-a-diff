import { commitOf, commitsBetween, diffText, isAncestor } from '@once-upon-a-diff/adapters/git';
import { contentHash, parseUnifiedDiff } from '@once-upon-a-diff/stories/diff';
import { movedSince } from '@once-upon-a-diff/stories/local/diff';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { shortSha } from '@once-upon-a-diff/terms/text';
import type { DiffFile, Freshness } from '@once-upon-a-diff/contracts/types';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { touchedBy, type FreshnessChapterFiles } from './touched-chapters.ts';

/** What changed in a file since a commit: its kind, and its hunks' old sides. */
export interface FileChange {
  kind: DiffFile['kind'];
  hunks: { oldStart: number; oldLines: number }[];
}

/** A local story's range: the commits its diff is between (base is the merge-base), as it was or as it is. */
interface Range {
  base: string;
  head: string;
}

/** Each file of a range's diff, by its path, with what its change says (diff.ts contentHash). */
const contentsOf = (repo: string, range: Range): Map<string, string> =>
  new Map(
    [...parseUnifiedDiff(diffText(repo, range.base, range.head)).values()].map((file) => [
      file.rel,
      contentHash(file),
    ]),
  );

/** A landed story (its base is its head) has no changes; throws when git can't read a commit. */
export function localChanges(repo: string, then: Range, now: Range): Map<string, FileChange> {
  const out = new Map<string, FileChange>();
  if (now.base === now.head) {
    return out;
  }
  for (const [what, sha] of [
    ['story', then.head],
    ['base', then.base],
  ] as const) {
    if (!commitOf(repo, sha)) {
      throw new Error(`git doesn't have the ${what} commit ${shortSha(sha)} any more`);
    }
  }
  const before = contentsOf(repo, then);
  const after = contentsOf(repo, now);
  const changed = new Set(
    [...new Set([...before.keys(), ...after.keys()])].filter(
      (rel) => before.get(rel) !== after.get(rel),
    ),
  );
  if (!changed.size) {
    return out;
  }
  const hunks = parseUnifiedDiff(diffText(repo, then.head, now.head));
  // a file renamed since is gone from the new range: its old path finds the renamed entry, so a comment on it is flagged
  const renamed = new Map(
    [...hunks.values()].flatMap((file) => (file.renamed_from ? [[file.renamed_from, file]] : [])),
  );
  for (const rel of changed) {
    const file = hunks.get(rel) || renamed.get(rel);
    out.set(rel, {
      kind: file ? file.kind : 'modified',
      hunks: (file?.hunks || []).map((hunk) => ({
        oldStart: hunk.oldStart,
        oldLines: hunk.oldLines,
      })),
    });
  }
  return out;
}

/** A story that follows HEAD is at its own range; a pinned one stays at the range it was told over, so `movedSince` decides. */
export function liveRange(meta: StoryMeta): { base: string | null; head: string | null } {
  const moved = movedSince(meta as Parameters<typeof movedSince>[0]);
  return {
    base: moved?.base_oid || meta.base_oid || null,
    head: moved?.head_oid || meta.head_oid || null,
  };
}

/** A new message, the same patch on a moved main, or a landed story (its empty diff would read all files changed) is current. */
export function localFreshness(meta: StoryMeta, chapters: FreshnessChapterFiles[]): Freshness {
  const told = meta.told_head_oid;
  const repo = meta.repo_path && gitDirOf(meta);
  if (!told || !repo) {
    return { state: 'n/a' };
  }
  const { head, base } = liveRange(meta);
  const known = { story_head: told, current_head: head || null, local: true };
  if (!head || !base) {
    return { state: 'unknown', ...known, error: "the story's commits are not known" };
  }
  const toldBase = meta.told_base_oid || base;
  if (isUnchanged({ told, toldBase, head, base })) {
    return currentLocal(known);
  }
  return compareLocal(repo, { told, toldBase, head, base }, { known, chapters });
}

interface LocalCommits {
  told: string;
  toldBase: string;
  head: string;
  base: string;
}

interface Known {
  story_head: string;
  current_head: string | null;
  local: boolean;
}

const isUnchanged = ({ told, toldBase, head, base }: LocalCommits) =>
  (told === head && toldBase === base) || base === head;

const currentLocal = (known: Known) => ({
  state: 'current' as const,
  ...known,
  newer: 0,
  changed_files: [],
  chapters_touched: [],
});

function compareLocal(
  repo: string,
  { told, toldBase, head, base }: LocalCommits,
  { known, chapters }: { known: Known; chapters: FreshnessChapterFiles[] },
): Freshness {
  let changes: Map<string, FileChange>;
  try {
    changes = localChanges(repo, { base: toldBase, head: told }, { base, head });
  } catch (e) {
    return {
      state: 'unknown',
      ...known,
      error: `couldn't compare with the commit the story was told over: ${(e as Error).message}`,
    };
  }
  if (!changes.size) {
    return currentLocal(known);
  }
  const rewritten = !isAncestor(repo, told, head);
  const files = new Set(changes.keys());
  return {
    state: 'stale',
    ...known,
    newer: rewritten ? null : commitsBetween(repo, told, head).length,
    rewritten,
    changed_files: [...files],
    chapters_touched: touchedBy(chapters, files),
  };
}

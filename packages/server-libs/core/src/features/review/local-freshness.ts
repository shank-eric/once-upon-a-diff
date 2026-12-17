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

/**
 * What a local story's diff changed between two of its ranges: the files in only one of them or whose change differs
 * (the +/- lines, so a patch re-applied onto a moved base, or a new message on the same patch, changes nothing).
 * Not the commit graph: an amend, a rebase and a plain new commit are all just two ranges. Each file is keyed by its path
 * now, with its kind and, from `git diff then.head now.head`, its hunks (approximate when the base moved too). A landed
 * story (its base is its head: nothing of its own left) has no changes. Throws when git can't read a commit.
 */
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

/**
 * Where a local story's branch is now: the commits freshness, `since` and the read marks all measure against. A story
 * that follows HEAD is at its own range (refreshLocal keeps it current); a pinned one stays at the range it was told over,
 * so the tips its refs have now (movedSince) are what count.
 */
export function liveRange(meta: StoryMeta): { base: string | null; head: string | null } {
  const moved = movedSince(meta as Parameters<typeof movedSince>[0]);
  return {
    base: moved?.base_oid || meta.base_oid || null,
    head: moved?.head_oid || meta.head_oid || null,
  };
}

/**
 * A local story is stale when its diff now says something the chapters were not told over (told_head_oid, told_base_oid):
 * a new commit, an amend, a rebase that changed a patch. A new message, or the same patch on a moved main, is current, and so
 * is a story that landed in its base (its diff is empty, so every told file would read as changed). A pinned story is
 * measured against where its branch is now (movedSince). 'n/a' for a story with no told plan, 'unknown' when git can't
 * read the commits it was told over.
 */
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

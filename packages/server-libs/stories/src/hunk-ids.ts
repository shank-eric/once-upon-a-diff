/*
 * Hunk ids: every hunk of a diff has one, `h1`, `h2`, ... in diff order across all its files (binary files and files with
 * no hunks have none). `once-upon story brief` lists them, and a plan chapter says `"hunks": ["h7", "h8"]` instead of typing a
 * ref object for each: expandHunks turns the ids into refs on the hunk's own lines, which cover it (hunk-coverage.ts).
 *
 * Ids are against the story's diff (pr.diff, or a local story's local.diff), never the display variant (local-w.diff).
 * Once expanded the refs are plain data, so a later diff that shifts the ids cannot re-point them.
 */
import type { DiffFile, DiffHunk } from '@once-upon-a-diff/contracts/types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import { sidesOf } from './hunk-coverage.ts';
import type { Plan, PlanChapter, PlanFile, PlanRef } from './chapters.ts';
import { commitOfChapter, isCommitOf, type HunkOwners } from './commit-owner.ts';

export interface HunkEntry {
  id: string;
  rel: string;
  hunk: DiffHunk;
  /** the side a ref on it points at: R, or L for a hunk that only removes lines (as hunkRef does) */
  side: Side;
  start: number;
  end: number;
}

/** The hunks of a diff with their ids, in diff order. */
export function hunkIdsOf(diff: Map<string, DiffFile>): HunkEntry[] {
  const out: HunkEntry[] = [];
  for (const file of diff.values()) {
    if (file.binary) {
      continue;
    }
    for (const hunk of file.hunks) {
      const side: Side = hunk.lines.every((line) => !line.startsWith('+')) ? 'L' : 'R';
      const { start, end } = sidesOf(hunk)[side];
      out.push({ id: `h${out.length + 1}`, rel: file.rel, hunk, side, start, end });
    }
  }
  return out;
}

const relOfEntry = (entry: PlanFile) => (typeof entry === 'string' ? entry : entry.rel);

/** The label of a ref made from a hunk: the function its `@@` line names, else the file and lines. */
function labelOf(entry: HunkEntry): string {
  const name = entry.rel.split('/').pop();
  return entry.hunk.header || `${name} ${entry.start}-${entry.end}`;
}

/** Why a hunk id a chapter lists cannot be linked: not in the diff, or in a file the chapter does not list; null when it can. */
function hunkIdProblem(input: {
  where: string;
  id: string;
  entry: HunkEntry | undefined;
  listed: string[];
  total: number;
}): string | null {
  const { where, id, entry, listed, total } = input;
  if (!entry) {
    return `${where}: hunk ${id} is not in the diff (it has ${total ? `h1-h${total}` : 'no hunks'})`;
  }
  return listed.includes(entry.rel)
    ? null
    : `${where}: hunk ${id} is in ${entry.rel}, which the chapter does not list`;
}

/** Links a hunk the chapter listed by id (hunk-coverage.ts counts that as linking it), replacing an old ref with the same id (a leftover of an earlier telling). */
function putHunkRef(
  refs: PlanRef[],
  id: string,
  entry: HunkEntry,
  own: { start: number; end: number } | undefined,
): void {
  const ref: PlanRef = {
    id,
    path: entry.rel,
    side: entry.side,
    start: own ? own.start : entry.start,
    end: own ? own.end : entry.end,
    label: labelOf(entry),
    hunk: true,
  };
  const old = refs.findIndex((other) => other.id === id);
  if (old < 0) {
    refs.push(ref);
  } else {
    refs[old] = ref;
  }
}

/**
 * Turns each chapter's `hunks` ids into refs (id = the hunk id, so the text can link `ref:h7`), then drops `hunks`.
 * Changes the plan in place. A plan with no `hunks` is left as it is. Problems, one line each: an id not in the diff, a
 * hunk in a file the chapter does not list (placement stays the plan's call). A ref already named like the hunk is
 * replaced by the hunk's own, wherever the old one points. owners (commit-hunks.ts): a chapter with a `commit` gets, for
 * a hunk its commit made only in part, a ref narrowed to the lines that commit made.
 */
export function expandHunks(
  plan: Plan,
  diff: Map<string, DiffFile>,
  owners?: HunkOwners,
): { expanded: number; changed: boolean; problems: string[] } {
  const entries = hunkIdsOf(diff);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const problems: string[] = [];
  let expanded = 0;
  let changed = false; // a chapter had `hunks`, so the plan differs from the file it came from even when no ref was made
  (plan.chapters || []).forEach((chapter: PlanChapter, index) => {
    if (chapter.hunks === undefined) {
      return;
    }
    changed = true;
    const where = `chapter ${index + 1}`;
    const ids = Array.isArray(chapter.hunks) ? chapter.hunks.map(String) : [];
    if (!Array.isArray(chapter.hunks)) {
      problems.push(`${where}: "hunks" is a list of hunk ids like ["h1", "h2"]`);
    }
    const listed = (chapter.files || []).map(relOfEntry);
    const refs = chapter.refs || [];
    for (const id of ids) {
      const entry = byId.get(id);
      const problem = hunkIdProblem({ where, id, entry, listed, total: entries.length });
      if (problem !== null) {
        problems.push(problem);
        continue;
      }
      const own = owners?.get(id)?.find((part) => isCommitOf(commitOfChapter(chapter), part));
      putHunkRef(refs, id, entry!, own);
      expanded++;
    }
    chapter.refs = refs;
    delete chapter.hunks;
  });
  return { expanded, changed, problems };
}

/** expandHunks for a publisher: refuses the plan, with every problem, as readyPlan does. Returns how many refs it made and whether the plan changed (write it back). */
export function expandHunksForPublish(
  plan: Plan,
  diff: Map<string, DiffFile>,
): { expanded: number; changed: boolean } {
  const { expanded, changed, problems } = expandHunks(plan, diff);
  if (problems.length) {
    throw new Error(`chapters.json can't be published:\n  - ${problems.join('\n  - ')}`);
  }
  return { expanded, changed };
}

/*
 * The commit chapters' problems: which hunks a chapter points at that its commit did not make, and which it makes without a pointer.
 */
import type { Chapter, DiffFile } from '@once-upon-a-diff/contracts/types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import { toSide } from '@once-upon-a-diff/terms/line-refs';
import { LOCKFILES, SMALL_FILE_LINES, sidesOf, countedRefs } from './hunk-coverage.ts';
import type { CoverageOptions } from './hunk-coverage.ts';
import { hunkIdsOf, type HunkEntry } from './hunk-ids.ts';
import { commitOfChapter, isCommitOf, type HunkOwners } from './commit-owner.ts';

const sameSide = (ref: { side?: unknown }, side: Side) => toSide(ref.side as string) === side;

/**
 * The commit chapters' problems, one line each, in two lists. `wrong`: a ref or hunk of a chapter sits on a hunk its
 * commit did not make ("chapter 3: src/a.ts:7-9 is made by commit 4, not commit 3"). `missing`: a part of a hunk its
 * commit made that the chapter has no pointer on ("chapter 2: no ref on src/a.ts:5-5, which commit 2 made"). A chapter
 * with no `commit` is left alone, and a file the chapter tells whole (listed with `whole`, or small, deleted or a
 * lockfile and listed with no line refs) needs no pointer.
 */
export function commitProblems(
  plan: { chapters?: { commit?: unknown }[] },
  chapters: Chapter[],
  diff: Map<string, DiffFile>,
  { owners, options }: { owners: HunkOwners; options: CoverageOptions },
): { wrong: ChapterLine[]; missing: ChapterLine[] } {
  const wrong: ChapterLine[] = [];
  const missing: ChapterLine[] = [];
  const entries = hunkIdsOf(diff);
  (plan.chapters || []).forEach((planned, index) => {
    const commit = commitOfChapter(planned);
    const chapter = chapters[index];
    if (commit === undefined || !chapter || chapter.auto || chapter.since) {
      return;
    }
    const refs = countedRefs(chapter, index, options).filter((ref) => ref.start !== undefined);
    const ctx = { number: index + 1, commit, chapter, refs, diff, owners };
    for (const entry of entries) {
      const found = entryProblem(entry, ctx);
      if (found?.kind === 'wrong') {
        wrong.push(found.problem);
      } else if (found) {
        missing.push(found.problem);
      }
    }
  });
  return { wrong, missing };
}

interface ChapterLine {
  chapter: number;
  line: string;
}

interface CommitChapter {
  number: number;
  commit: NonNullable<ReturnType<typeof commitOfChapter>>;
  chapter: Chapter;
  refs: ReturnType<typeof countedRefs>;
  diff: Map<string, DiffFile>;
  owners: HunkOwners;
}

/** Whether the chapter tells a file whole: listed with `whole`, or small, deleted or a lockfile and listed with no line refs. */
function tellsWholeFile(ctx: CommitChapter, entry: HunkEntry, file: DiffFile): boolean {
  const listed = ctx.chapter.files.find((one) => one.rel === entry.rel);
  if (!listed) {
    return false;
  }
  if (listed.whole) {
    return true;
  }
  const small = file.stats.added + file.stats.removed <= SMALL_FILE_LINES;
  const unpointed = !ctx.refs.some((ref) => ref.path === entry.rel);
  return unpointed && (small || file.kind === 'deleted' || LOCKFILES.test(entry.rel));
}

/** The problem one hunk makes for a commit chapter, or null when the chapter treats it right. */
function entryProblem(
  entry: HunkEntry,
  ctx: CommitChapter,
): { kind: 'wrong' | 'missing'; problem: ChapterLine } | null {
  const parts = ctx.owners.get(entry.id);
  const file = ctx.diff.get(entry.rel);
  if (!parts || !file) {
    return null;
  }
  const own = parts.find((part) => isCommitOf(ctx.commit, part));
  const tellsWhole = tellsWholeFile(ctx, entry, file);
  if (!own) {
    const sides = sidesOf(entry.hunk);
    const touching = ctx.refs.some(
      (ref) =>
        ref.path === entry.rel &&
        ref.start! <= sides[toSide(ref.side)].end &&
        (ref.end as number) >= sides[toSide(ref.side)].start,
    );
    if (!touching && !tellsWhole) {
      return null;
    }
    const where = `${entry.rel}:${entry.side === 'L' ? 'L' : ''}${entry.start}-${entry.end}`;
    const makers = parts.map((part) => part.commit).join(', ');
    return {
      kind: 'wrong',
      problem: {
        chapter: ctx.number,
        line: `${where} (hunk ${entry.id}) is made by commit ${makers}, not commit ${ctx.commit}`,
      },
    };
  }
  const pointed = ctx.refs.some(
    (ref) =>
      ref.path === entry.rel &&
      sameSide(ref, own.side) &&
      ref.start! <= own.end &&
      (ref.end as number) >= own.start,
  );
  if (tellsWhole || pointed) {
    return null;
  }
  return {
    kind: 'missing',
    problem: {
      chapter: ctx.number,
      line: `no ref on ${entry.rel}:${own.side === 'L' ? 'L' : ''}${own.start}-${own.end} (hunk ${entry.id}), which commit ${own.commit} made`,
    },
  };
}

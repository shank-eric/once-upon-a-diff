/*
 * A local story's Update: the first chapter is the new "Since you read it" one and the earlier chapters stay as published.
 */
import { entryOf } from './chapters.ts';
import { sameSha } from '@once-upon-a-diff/terms/text';
import { canonical, withoutGoneFiles, withoutKey } from './validate.ts';
import { coverageProblems, type PublishCheck } from './rebuild-coverage.ts';
import type { Plan, PlanChapter } from './chapters.ts';

/**
 * Why a local story's Update can't be published as it is: [] when it can. The first chapter is the new "Since you read it"
 * one, ending at the story's head (`headOid`); every chapter after it is a chapter of `before`, as published (a file the
 * update's commits removed may leave its chapter, as the skill allows); and the whole diff is placed and covered.
 */
export function updateProblems(
  before: Plan,
  after: Plan,
  headOid: string | null | undefined,
  check: PublishCheck,
): string[] {
  const { diff } = check;
  const now = after.chapters || [];
  const old = before.chapters || [];
  const problems: string[] = [];
  const since = now[0]?.since as { to?: string } | undefined;
  if (!since || !sameSha(since.to, headOid)) {
    problems.push(
      `the first chapter must be a new "Since you read it" chapter (a \`since\` {from, to, commits}) ending at the story's head ${String(headOid || '').slice(0, 7)}; \`once-upon since --story ID\` says what it covers`,
    );
  }
  if (now.length - 1 !== old.length) {
    problems.push(
      `the update adds one chapter and keeps the ${old.length} before it (${now.length - 1} after it here)`,
    );
  }
  const filesOf = (chapter: PlanChapter) =>
    (chapter.files || []).map((entry) => entryOf(entry).rel);
  // a chapter published with no key may have been given one since: that is not the author changing it
  const bare = (chapter: PlanChapter, keyless: boolean) => {
    const { files: _files, ...rest } = keyless ? withoutKey(chapter) : chapter;
    return rest as Record<string, unknown>;
  };
  // the fields that differ between the published chapter and the kept one, files aside; refs and files on a file the update removed from the diff may go
  const changedParts = (was: PlanChapter, now: PlanChapter): string[] => {
    const keyless = was.key === undefined;
    const [was0, now0] = [
      bare(withoutGoneFiles(was, diff), keyless),
      bare(withoutGoneFiles(now, diff), keyless),
    ];
    return [...new Set([...Object.keys(was0), ...Object.keys(now0)])]
      .filter((field) => canonical(was0[field]) !== canonical(now0[field]))
      .sort();
  };
  old.forEach((chapter, i) => {
    const kept = now[i + 1];
    if (!kept) {
      return;
    }
    const left = new Set(filesOf(chapter));
    const changed = changedParts(chapter, kept);
    if (filesOf(kept).some((rel) => !left.has(rel))) {
      changed.push('files it did not list');
    }
    if (changed.length) {
      problems.push(
        `chapter "${chapter.title || ''}" changed (${changed.join(', ')}); the update keeps the earlier chapters as published, apart from refs and files on a file no longer in the diff`,
      );
    }
  });
  return [...problems, ...coverageProblems(before, after, check)];
}

/** Before a local story's Update is published: refuses it (throws, with every problem) unless it is the one new chapter first and the earlier ones as they were. */
export function vetUpdate(
  before: Plan,
  after: Plan,
  headOid: string | null | undefined,
  check: PublishCheck,
): void {
  const problems = updateProblems(before, after, headOid, check);
  if (problems.length) {
    throw new Error(`this update can't be published:\n  - ${problems.join('\n  - ')}`);
  }
}

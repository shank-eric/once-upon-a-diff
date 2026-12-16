/*
 * Rebuilding a story the reviewer already has: the panel's "Rebuild story"
 * (mode 'rebuild', the whole story re-told on the current diff) and "Rebuild
 * from here" (mode 'rebuild_from' with from_step N: chapters 1..N-1 stay
 * exactly as published, N and later are re-told).
 *
 * The story keeps its id and URL. When the new chapters.json is published
 * (`once-upon publish` for a PR, `once-upon local --chapters` for a local
 * story) while a rebuild request is pending:
 *   - rebuildProblems() refuses it when a kept chapter changed, a file of the
 *     diff has no chapter, or a hunk isn't covered (the whole story's coverage,
 *     not only the re-told part)
 *   - carryDrafts() keeps every drafted comment of the re-told chapters the new
 *     ones dropped: a draft whose line is still in the diff moves to the chapter
 *     that now tells that line or file (`carried`), and one whose line isn't is
 *     kept and flagged (`unmapped`), so nothing is dropped silently
 *   - questionMoves() points each question asked on a re-told chapter at the
 *     chapter that now tells its file (or the Overview), and retireReads() sets
 *     aside a read of a chapter whose files changed in the rebuild
 */
import { plural } from '@once-upon-a-diff/terms/text';
import { coverageProblems, type PublishCheck } from './rebuild-coverage.ts';
import { canonical, withoutKey } from './validate.ts';
import { carryDrafts } from './rebuild-carry.ts';
import type { Plan } from './chapters.ts';

export { carryDrafts, questionMoves, readsToRetire } from './rebuild-carry.ts';
export type { PublishCheck } from './rebuild-coverage.ts';
export { updateProblems, vetUpdate } from './rebuild-update.ts';

/** What a rebuild's rules read of its request. */
export type RebuildAskFields = { mode?: string; from_step?: number | null };

export const REBUILD_MODES = ['rebuild', 'rebuild_from'];
export const isRebuild = (build: { mode?: string } | null | undefined): boolean =>
  !!build && REBUILD_MODES.includes(build.mode as string);

/** The first step a rebuild re-tells: from_step for rebuild_from, 1 for a whole rebuild. */
export const firstRetold = (build: RebuildAskFields | null | undefined): number =>
  build && build.mode === 'rebuild_from' && Number(build.from_step) > 1
    ? Number(build.from_step)
    : 1;

/** The kept chapters (1..from-1) that the new plan changed or lost: problem lines. */
function keptChapterProblems(before: Plan, after: Plan, from: number): string[] {
  const problems: string[] = [];
  const old = (before.chapters || []).slice(0, from - 1);
  const now = after.chapters || [];
  old.forEach((chapter, i) => {
    if (!now[i]) {
      problems.push(`chapter ${i + 1} is gone; chapters 1-${from - 1} must stay as published`);
    } else if (
      // a chapter published with no key may have been given one since (assignKeys): that is not the author changing it
      canonical(chapter.key === undefined ? withoutKey(chapter) : chapter) !==
      canonical(chapter.key === undefined ? withoutKey(now[i]) : now[i])
    ) {
      problems.push(
        `chapter ${i + 1} ("${chapter.title || ''}") changed; chapters 1-${from - 1} must stay exactly as published (copy them from the published chapters.json)`,
      );
    }
  });
  if (now.length < from) {
    problems.push(
      `there's no chapter ${from}: a rebuild from chapter ${from} re-tells it and what follows`,
    );
  }
  return problems;
}

/**
 * Why a rebuild can't be published as it is: [] when it can. build is the pending request ({mode, from_step}), before
 * chapters.json as published before the rebuild, after the new one, and diff the diff the story tells now.
 */
export function rebuildProblems(
  build: RebuildAskFields,
  before: Plan,
  after: Plan,
  check: PublishCheck,
): string[] {
  const from = firstRetold(build);
  return [
    ...(from > 1 ? keptChapterProblems(before, after, from) : []),
    ...coverageProblems(before, after, check),
  ];
}

/** One line on what a rebuild kept, for the request's note and the panel. */
export function rebuildNote(
  build: RebuildAskFields,
  counts: { carried?: number; unmapped?: number; moved?: number; retired?: number } = {},
): string {
  const from = firstRetold(build);
  const what = from > 1 ? `Re-told from chapter ${from}` : 'Re-told the whole story';
  const says: [number | undefined, (count: number) => string][] = [
    [counts.carried, (count) => `kept ${plural(count, 'draft')}`],
    [counts.unmapped, (count) => `flagged ${plural(count, 'draft')} whose line left the diff`],
    [counts.moved, (count) => `moved ${plural(count, 'question')}`],
    [counts.retired, (count) => `${plural(count, 'chapter')} to read again`],
  ];
  const parts = says.flatMap(([count, say]) => (count ? [say(count)] : []));
  return parts.length ? `${what}: ${parts.join(', ')}.` : `${what}.`;
}

/**
 * Before a rebuild is published: refuses it (throws, with every problem) unless it keeps what it must and tells the
 * whole diff, then carries the dropped drafts into `after`. Returns the counts for afterRebuild.
 */
export function vetRebuild(
  build: RebuildAskFields,
  before: Plan,
  after: Plan,
  check: PublishCheck,
): { carried: number; unmapped: number } {
  const problems = rebuildProblems(build, before, after, check);
  if (problems.length) {
    throw new Error(`this rebuild can't be published:\n  - ${problems.join('\n  - ')}`);
  }
  return carryDrafts(before, after, check.diff, firstRetold(build));
}

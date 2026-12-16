import type { Chapter, DiffFile } from '@once-upon-a-diff/contracts/types';
import { chaptersOf, type Plan } from './chapters.ts';
import { LOCKFILES, SMALL_FILE_LINES } from './hunk-coverage.ts';
import { LIMITS, fail, panelNumbers, warn, wordCount, type Finding } from './finding.ts';

function wordFindings(chapter: Chapter, num: number | undefined): Finding[] {
  const words = wordCount(chapter.narrative);
  if (!words) {
    return []; // no narrative is a shape failure, not a length
  }
  const message = `${words} words (the skill asks for about 150-300)`;
  if (words > LIMITS.wordsWarnOver) {
    return [warn('length', message, num, 'too-long')];
  }
  return words < LIMITS.wordsWarnUnder ? [warn('length', message, num, 'too-short')] : [];
}

/**
 * The skill's exemptions: only a journey step splits by size; a "Since you read it" chapter lists every file of its commits;
 * a `whole` file, a lockfile and a deleted file cost the reader little.
 */
function fileCountFindings(
  chapter: Chapter,
  diff: Map<string, DiffFile>,
  num: number | undefined,
): Finding[] {
  // SKILL.md has no exemption for a sweep of small files, but published stories have them (one mechanical change over
  // dozens of small files), and hunk coverage already treats a file of SMALL_FILE_LINES or fewer as told by being
  // listed: so only the bigger files can fail the step, and a long list of small ones is a warning
  const counted = chapter.files
    .filter((entry) => {
      const file = diff.get(entry.rel);
      return !entry.whole && !LOCKFILES.test(entry.rel) && file?.kind !== 'deleted';
    })
    .map((entry) => diff.get(entry.rel))
    .filter((file): file is DiffFile => !!file);
  const big = counted.filter(
    (file) => file.stats.added + file.stats.removed > SMALL_FILE_LINES,
  ).length;
  if (big > LIMITS.filesFailOver) {
    return [
      fail(
        'files',
        `${big} files over ${SMALL_FILE_LINES} changed lines in one step (split it past ${LIMITS.filesFailOver})`,
        num,
      ),
    ];
  }
  if (counted.length > LIMITS.filesWarnOver) {
    return [
      warn(
        'files',
        `${counted.length} files in one step, ${counted.length - big} of them small (${SMALL_FILE_LINES} changed lines or fewer); the skill says to split past about ${LIMITS.filesWarnOver}`,
        num,
      ),
    ];
  }
  return [];
}

function refCountFindings(chapter: Chapter, num: number | undefined): Finding[] {
  if (chapter.refs.length === 0 && chapter.files.length) {
    return [
      warn(
        'length',
        'no refs (the skill asks for 2-4 for the hunks the text discusses)',
        num,
        'no-refs',
      ),
    ];
  }
  if (chapter.refs.length > LIMITS.refsWarnOver) {
    return [
      warn('length', `${chapter.refs.length} refs (the skill asks for 2-4)`, num, 'too-many-refs'),
    ];
  }
  return [];
}

export function lengthFindings(plan: Plan, diff: Map<string, DiffFile>): Finding[] {
  const chapters = chaptersOf(plan);
  const journey = (plan.mode || 'journey') !== 'chronological';
  const numbers = panelNumbers(chapters);
  return chapters.flatMap((chapter, index) => {
    if (chapter.auto) {
      return [];
    }
    const num = numbers[index];
    return [
      ...wordFindings(chapter, num),
      ...(journey && !chapter.since ? fileCountFindings(chapter, diff, num) : []),
      ...(chapter.since ? [] : refCountFindings(chapter, num)),
    ];
  });
}

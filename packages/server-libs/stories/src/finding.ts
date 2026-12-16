import type { Chapter } from '@once-upon-a-diff/contracts/types';

export type Check =
  | 'placement'
  | 'partials'
  | 'hunks'
  | 'hunk-commit'
  | 'plan'
  | 'refs'
  | 'comments'
  | 'length'
  | 'files'
  | 'shape'
  | 'links';

/**
 * What a length or shape finding is, for the fix that suits it (story-report.ts): one rule covers findings that need
 * different fixes, so the rule alone does not say what to do.
 */
export type Kind =
  | 'unwritten'
  | 'too-long'
  | 'too-short'
  | 'no-refs'
  | 'too-many-refs'
  | 'no-opener'
  | 'opener-number'
  | 'opener-title'
  | 'no-closer'
  | 'closer-number'
  | 'closer-title'
  | 'headline'
  | 'answer'
  | 'no-overview'
  | 'title-long'
  | 'summary-long'
  | 'thin-whole'
  | 'thin-hunk';

export interface Finding {
  level: 'fail' | 'warn';
  check: Check;
  /** what the finding is, on the length and shape rules */
  kind?: Kind;
  /** the chapter's number, 1-based, when the finding is about one */
  chapter?: number;
  message: string;
}

/** The skill's own numbers. Words and refs are targets (warn); more files than filesFailOver is a step that should have been split. */
export const LIMITS = {
  wordsWarnOver: 300,
  wordsWarnUnder: 100,
  filesWarnOver: 8,
  filesFailOver: 12,
  refsWarnOver: 6,
  titleMax: 60,
  summaryMax: 240,
  answerMax: 400,
};

export const fail = (check: Check, message: string, chapter?: number, kind?: Kind): Finding => ({
  level: 'fail',
  check,
  ...(kind ? { kind } : {}),
  message,
  ...(chapter ? { chapter } : {}),
});
export const warn = (check: Check, message: string, chapter?: number, kind?: Kind): Finding => ({
  level: 'warn',
  check,
  ...(kind ? { kind } : {}),
  message,
  ...(chapter ? { chapter } : {}),
});

/** Words of a chapter's narrative, as a reader counts them: a ref link counts its text, not its target. */
export function wordCount(narrative: string): number {
  return (narrative.replace(/\]\(ref:[^)\s]*\)/g, ']').match(/\S+/g) || []).length;
}

/** The number the panel shows for each chapter, which findings use: a "Since you read it" or leftover chapter has none. */
export function panelNumbers(chapters: Chapter[]): (number | undefined)[] {
  let next = 0;
  return chapters.map((chapter) => (chapter.since || chapter.auto ? undefined : ++next));
}

export const named = (num: number | undefined) =>
  num ? `chapter ${num}` : 'a "Since you read it" chapter';

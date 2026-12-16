import type { Chapter } from '@once-upon-a-diff/contracts/types';
import { chaptersOf, type Plan } from './chapters.ts';
import { LIMITS, fail, panelNumbers, warn, type Finding } from './finding.ts';

/** The finding for a chapter still being written: a skeleton has it on every chapter, so a publish's summary leaves it out. */
const NO_NARRATIVE = 'the chapter has no narrative';

const withoutNumber = (title: string) =>
  title
    .replace(/^\s*chapter\s+\d+\s*[:.–—-]\s*/i, '')
    .trim()
    .toLowerCase();

/** A title as a heading or a closer is compared with it: no "Chapter N:", no inline-code backticks, one case and spacing. */
const plainTitle = (title: string) => withoutNumber(title.replace(/`/g, '')).replace(/\s+/g, ' ');

/** Where a chapter stands among the numbered ones: its panel number, its place (0-based) and the chapter after it. */
interface Standing {
  num: number | undefined;
  position: number;
  next: Chapter | undefined;
}

function openerFinding(chapter: Chapter, lines: string[], { num, position }: Standing) {
  const opener = /^#{1,6}\s+Chapter\s+(\d+)\s*:\s*(.*)$/i.exec(lines[0]);
  if (!opener) {
    return fail(
      'shape',
      'the narrative does not open with "### Chapter N: title"',
      num,
      'no-opener',
    );
  }
  if (Number(opener[1]) !== position + 1) {
    return fail(
      'shape',
      `the narrative opens as chapter ${opener[1]}, not chapter ${position + 1}`,
      num,
      'opener-number',
    );
  }
  return plainTitle(opener[2]) === plainTitle(chapter.title)
    ? null
    : fail(
        'shape',
        `the narrative's heading "${opener[2].trim()}" is not the chapter's title`,
        num,
        'opener-title',
      );
}

function closerFinding(lines: string[], { num, position, next }: Standing & { next: Chapter }) {
  const last = lines.filter(Boolean).pop() || '';
  const closer = /^Next is chapter (\d+),\s*(.*?)\.?$/i.exec(last);
  if (!closer) {
    return fail(
      'shape',
      'the narrative does not close with "Next is chapter N, title."',
      num,
      'no-closer',
    );
  }
  if (Number(closer[1]) !== position + 2) {
    return fail(
      'shape',
      `the narrative's closing line names "${last}", not the chapter that follows`,
      num,
      'closer-number',
    );
  }
  // published stories often shorten the title while naming the right chapter, so only the number fails
  return plainTitle(closer[2]) === plainTitle(next.title)
    ? null
    : warn(
        'shape',
        `the narrative's closing line "${last}" does not repeat the next chapter's title`,
        num,
        'closer-title',
      );
}

function narrativeFindings(chapter: Chapter, standing: Standing): Finding[] {
  const text = chapter.narrative.trim();
  if (!text) {
    return [fail('shape', NO_NARRATIVE, standing.num, 'unwritten')];
  }
  const lines = text.split('\n').map((line) => line.trim());
  const { next } = standing;
  return [
    openerFinding(chapter, lines, standing),
    next ? closerFinding(lines, { ...standing, next }) : null,
  ].filter((finding): finding is Finding => finding !== null);
}

function chapterShapeFindings(chapter: Chapter, standing: Standing): Finding[] {
  const headline = /[.!?]\s+\S/.test(chapter.headline.trim())
    ? [warn('shape', 'the headline is more than one sentence', standing.num, 'headline')]
    : [];
  return [...narrativeFindings(chapter, standing), ...headline];
}

function answerFindings(plan: Plan, numbers: (number | undefined)[]): Finding[] {
  return (plan.chapters || []).flatMap((chapter, index) =>
    typeof chapter.answer === 'string' && chapter.answer.length > LIMITS.answerMax
      ? [
          warn(
            'shape',
            `the answer is ${chapter.answer.length} characters (at most ${LIMITS.answerMax})`,
            numbers[index],
            'answer',
          ),
        ]
      : [],
  );
}

function storyTextFindings(plan: Plan): Finding[] {
  const out: Finding[] = [];
  if (!plan.overview && !plan.summary && !plan.plan) {
    out.push(warn('shape', 'the story has no overview', undefined, 'no-overview'));
  }
  if ((plan.title || '').length > LIMITS.titleMax) {
    out.push(
      warn(
        'shape',
        `the title is ${plan.title!.length} characters (at most ${LIMITS.titleMax})`,
        undefined,
        'title-long',
      ),
    );
  }
  if ((plan.summary || '').length > LIMITS.summaryMax) {
    out.push(
      warn(
        'shape',
        `the summary is ${plan.summary!.length} characters (at most ${LIMITS.summaryMax})`,
        undefined,
        'summary-long',
      ),
    );
  }
  return out;
}

/** The chapters as the panel numbers them: a "Since you read it" chapter has no number. */
export function shapeFindings(plan: Plan): Finding[] {
  const chapters = chaptersOf(plan);
  const numbered = chapters
    .map((chapter, index) => ({ chapter, index }))
    .filter(({ chapter }) => !chapter.since && !chapter.auto);
  const numbers = panelNumbers(chapters);
  return [
    ...numbered.flatMap(({ chapter, index }, position) =>
      chapterShapeFindings(chapter, {
        num: numbers[index],
        position,
        next: numbered[position + 1]?.chapter,
      }),
    ),
    ...answerFindings(plan, numbers),
    ...storyTextFindings(plan),
  ];
}

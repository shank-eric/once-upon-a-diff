/*
 * What a chapter's writer reads: `sliceOf` is the writer's packet for one chapter of a plan (fragments.ts lays the writer's fragment back).
 */
import { entryOf, refOf, type Plan, type PlanChapter } from './chapters.ts';
import { expandHunks } from './hunk-ids.ts';
import { chapterKeyOf, chapterNumbers } from '@once-upon-a-diff/terms/chapters';
import type { DiffFile, DiffHunk } from '@once-upon-a-diff/contracts/types';

const MAX_LINES_PER_FILE = 400;

/** A plan's per-chapter key points (points.json): what to say, and what a neighbour owns. */
export type Points = Record<string, { points?: string[]; hands_off?: string[] }>;

/** A hunk's lines, each prefixed with its line number on the side it is on: R for new and context lines, L for removed. */
export function numberedHunk(hunk: DiffHunk): string[] {
  const out: string[] = [];
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  for (const line of hunk.lines) {
    if (line.startsWith('-')) {
      out.push(`L${oldLine++}\t${line}`);
    } else if (line.startsWith('+')) {
      out.push(`R${newLine++}\t${line}`);
    } else if (line.startsWith(' ')) {
      out.push(`R${newLine}\t${line}`);
      oldLine++;
      newLine++;
    } else {
      out.push(`\t${line}`);
    }
  }
  return out;
}

/** A file's hunks, each under its `@@` line, with the line numbers to cite; cut off at `max` lines in all. */
function numbered(file: DiffFile, max: number): string[] {
  const out: string[] = [];
  for (const hunk of file.hunks) {
    out.push(
      `@@ old ${hunk.oldStart},${hunk.oldLines} new ${hunk.newStart},${hunk.newLines} ${hunk.header}`.trimEnd(),
    );
    for (const line of numberedHunk(hunk)) {
      if (out.length >= max) {
        out.push('… more lines in this file than a chapter needs; read the rest from pr.diff');
        return out;
      }
      out.push(line);
    }
  }
  return out;
}

/**
 * What a chapter's writer reads: the story map, its neighbours, its key points, and the diff of the files it tells with
 * the line numbers to cite (R new side, L old side). Null when the plan has no such chapter.
 */
export function sliceOf(
  given: Plan,
  which: string,
  diff: Map<string, DiffFile>,
  points: Points = {},
): string | null {
  // a chapter's `hunks` ids are shown as the refs they become at build (a copy: this only reads)
  const plan = structuredClone(given);
  expandHunks(plan, diff);
  const chapters = plan.chapters || [];
  // numbers are the reader's: a "Since you read it" chapter is not numbered (chapterNumbers), so the rest keep theirs
  const numbers = chapterNumbers(chapters);
  const index = /^\d+$/.test(which)
    ? numbers.indexOf(Number(which))
    : chapters.findIndex((chapter) => chapterKeyOf(chapter) === which);
  const chapter = chapters[index];
  if (!chapter) {
    return null;
  }
  const key = chapterKeyOf(chapter);
  const mine = points[key] || {};
  return [
    ...headerLines(chapters, index, numbers),
    ...pointLines(mine),
    ...refLines(chapter),
    ...fileLines(chapter, diff),
  ].join('\n');
}

const say = (chapter: PlanChapter) =>
  `${chapter.title || '(untitled)'}${chapter.headline ? `: ${chapter.headline}` : ''}`;

/** The chapter's own facts, its numbered neighbours and the story map. */
function headerLines(chapters: PlanChapter[], index: number, numbers: (number | null)[]): string[] {
  const chapter = chapters[index];
  const key = chapterKeyOf(chapter);
  const around = (step: number): string => {
    for (let i = index + step; i >= 0 && i < chapters.length; i += step) {
      if (numbers[i] !== null) {
        return say(chapters[i]);
      }
    }
    return 'none';
  };
  return [
    `# Chapter to write: ${chapter.title || key}`,
    `key: ${key}`,
    `number: ${numbers[index] ?? 'none (a "Since you read it" chapter)'}`,
    `headline: ${chapter.headline || ''}`,
    `scenario: ${chapter.scenario || ''}`,
    `summary: ${chapter.summary || ''}`,
    '',
    `Previous chapter: ${around(-1)}`,
    `Next chapter: ${around(1)}`,
    '',
    '## Story map (every chapter, for what not to repeat)',
    ...chapters.map(
      (other, i) =>
        `${numbers[i] ?? '-'}. ${say(other)}${i === index ? '  <- yours' : ''}${numbers[i] === null ? '  (not numbered)' : ''}`,
    ),
    '',
  ];
}

function pointLines(mine: Points[string]): string[] {
  const out: string[] = [];
  if (mine.points?.length) {
    out.push('## Points this chapter must make', ...mine.points.map((point) => `- ${point}`), '');
  }
  if (mine.hands_off?.length) {
    out.push(
      '## Do not re-explain (another chapter owns it)',
      ...mine.hands_off.map((point) => `- ${point}`),
      '',
    );
  }
  return out;
}

function refLines(chapter: PlanChapter): string[] {
  const refs = (chapter.refs || []).map(refOf);
  return [
    '## Refs this chapter has (link to one as [text](ref:<id>); add the ones you need to your fragment)',
    ...(refs.length
      ? refs.map(
          (ref) =>
            `- ${ref.id}: ${ref.path}${ref.start === undefined ? '' : ` ${ref.side}${ref.start}-${ref.end}`}${ref.label ? ` ${ref.label}` : ''}`,
        )
      : ['(none yet)']),
    '',
  ];
}

function fileLines(chapter: PlanChapter, diff: Map<string, DiffFile>): string[] {
  const out = ['## Files and their diff (R = new side line, L = old side line)', ''];
  for (const entry of (chapter.files || []).map(entryOf)) {
    const file = diff.get(entry.rel);
    const marks = [
      entry.partial ? `partial${entry.note ? `: ${entry.note}` : ''}` : '',
      entry.whole ? 'whole' : '',
    ].filter(Boolean);
    out.push(
      `### ${entry.rel}${file ? ` (${file.kind}, +${file.stats.added} -${file.stats.removed})` : ' (not in the diff)'}${marks.length ? ` [${marks.join('; ')}]` : ''}`,
    );
    if (file && !file.binary) {
      out.push(...numbered(file, MAX_LINES_PER_FILE));
    }
    out.push('');
  }
  return out;
}

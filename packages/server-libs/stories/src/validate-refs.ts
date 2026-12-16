import { REF_ID, refIdsIn } from '@once-upon-a-diff/terms/line-refs';
import type { ChapterRef, DiffFile } from '@once-upon-a-diff/contracts/types';
import { refOf, type Plan, type PlanRef } from './chapters.ts';

/** Whether a ref's path has left the diff (a fix round removed the file). */
export const isGone = (ref: PlanRef, diff: Map<string, DiffFile>) => !diff.has(refOf(ref).path);

export type RefWhere = { files?: string[]; diff?: Map<string, DiffFile>; owner?: string };

/** Why a ref's path is not good (not one of `files`, none, or not in the diff), or null. */
function refPathProblem(
  id: string,
  path: string,
  { files, diff, owner = 'the chapter' }: RefWhere,
): string | null {
  if (files && !files.includes(path)) {
    return `ref "${id}" is on ${path || '(no path)'}, which ${owner} does not list`;
  }
  if (!path) {
    return `ref "${id}" has no path`;
  }
  return diff && !diff.has(path) ? `ref "${id}" is on ${path}, which is not in the diff` : null;
}

/** Whether a ref names lines at all: `start` is set. */
const hasLines = (ref: PlanRef): boolean =>
  ref.start !== undefined && ref.start !== null && ref.start !== '';

/** Whether lines `start` to `end` are a range of whole numbers from line 1 up. */
const isLineRange = (start: number, end: number): boolean =>
  Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start;

/** The problems of a ref's lines (a range of whole numbers) and side (L or R); a ref with no `start` has neither. */
function refLinesProblems(id: string, ref: PlanRef): string[] {
  if (!hasLines(ref)) {
    return [];
  }
  const badRange = !isLineRange(Number(ref.start), Number(ref.end || ref.start));
  const badSide = ref.side !== undefined && ref.side !== 'L' && ref.side !== 'R';
  return [
    badRange ? `ref "${id}" has lines ${ref.start}-${ref.end ?? ref.start}, not a range` : null,
    badSide ? `ref "${id}" has side "${ref.side}", which is L or R` : null,
  ].filter((line): line is string => line !== null);
}

/** The problems of one ref; `ids` holds the ids the refs before it used, and takes this one. */
function refProblems(ref: PlanRef, ids: Set<string>, where: RefWhere): string[] {
  const id = String(ref.id ?? '');
  if (!REF_ID.test(id)) {
    return [`ref "${id}" is not an id (lower-case letters, digits and hyphens)`];
  }
  const usedTwice = ids.has(id) ? [`ref "${id}" is used twice`] : [];
  ids.add(id);
  const path = refPathProblem(id, String(ref.path ?? ''), where);
  return [...usedTwice, ...(path ? [path] : []), ...refLinesProblems(id, ref)];
}

/**
 * The problems of a refs list, as lines: an id that is not a slug or is used twice, a path that is not one of `files`
 * (any file when `files` is not given) or not in the diff, lines that are not a range, a side that is not L or R.
 */
export function refListProblems(refs: PlanRef[], where: RefWhere = {}): string[] {
  const ids = new Set<string>();
  return refs.flatMap((ref) => refProblems(ref, ids, where));
}

/** The problems of refs given with a text that links to them (an answer's, the overview's): bad refs, and links to ids not in the list. */
export function linkedRefProblems(refs: PlanRef[], text: string, where: RefWhere = {}): string[] {
  const ids = new Set(refs.map((ref) => String(ref.id ?? '')));
  return [
    ...refListProblems(refs, where),
    ...[...new Set(refIdsIn(text))]
      .filter((id) => !ids.has(id))
      .map((id) => `the text links to ref:${id}, which has no ref`),
  ];
}

/**
 * The refs an answer's text links to, from the JSON a `--refs` file holds: checked like a chapter's, and each `ref:<id>`
 * in `text` must be one of them. Throws with every problem. files: the
 * story's files, which a ref's path must be one of (the full path as the diff has it).
 */
export function answerRefs(raw: unknown, text: string, files?: string[]): ChapterRef[] {
  if (!Array.isArray(raw)) {
    throw new Error(
      'the refs file must hold a JSON list: [{"id": "load", "path": "src/a.js", "start": 40, "end": 58}]',
    );
  }
  const problems = linkedRefProblems(raw as PlanRef[], text, { files, owner: 'the story' });
  if (problems.length) {
    throw new Error(`refs:\n  - ${problems.join('\n  - ')}`);
  }
  return raw.map((ref) => refOf(ref as PlanRef));
}

export type PlanRefsOpts = {
  diff?: Map<string, DiffFile>;
  served?: Plan | null;
  pointers?: boolean;
  shotsOf?: string;
};
// shotsOf: the story's folder, whose shots/ must hold each file a chapter's shots name

export const prefixed = (prefix: string, lines: string[]): string[] =>
  lines.map((line) => `${prefix}: ${line}`);

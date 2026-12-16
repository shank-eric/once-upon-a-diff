/*
 * What the chapters of a story point at, per file: the pointers hunk-coverage.ts checks every hunk against.
 */
import type { Chapter, ChapterFile, DiffFile, LineSpan } from '@once-upon-a-diff/contracts/types';
import { refIdsIn, toSide } from '@once-upon-a-diff/terms/line-refs';
import { textOf } from './text-refs.ts';

export const SMALL_FILE_LINES = 40;
export const LOCKFILES =
  /(^|\/)(yarn\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|Gemfile\.lock|Cargo\.lock|poetry\.lock|composer\.lock|go\.sum|Podfile\.lock|bun\.lockb?)$/;

/** Does listing this file, with no line refs, cover all of it? */
function coveredByListing(file: DiffFile, entry: ChapterFile, chapter: Chapter): boolean {
  return (
    !!chapter.since ||
    file.kind === 'deleted' ||
    LOCKFILES.test(file.rel) ||
    file.stats.added + file.stats.removed <= SMALL_FILE_LINES
  );
}

/** The path a drafted comment names when it is on a line of a file of the diff (its full path), or null. */
function commentRel(
  comment: { path?: string; line?: number | string },
  rels: string[],
): string | null {
  const name = String(comment.path || '');
  return name && Number(comment.line) > 0 && rels.includes(name) ? name : null;
}

/** How a story's pointers are counted: `linked` counts a ref only when its chapter links it; `kept` marks (by index) the chapters left as published, which count every ref. */
export interface CoverageOptions {
  linked?: boolean;
  kept?: boolean[];
}

/** The refs of a chapter that count as pointers: all of them, or (linked) the ones its text links. */
export function countedRefs(
  chapter: Chapter,
  index: number,
  options: CoverageOptions,
): Chapter['refs'] {
  const noLinkedText = chapter.since || chapter.auto || !chapter.narrative.trim();
  if (!options.linked || options.kept?.[index] || noLinkedText) {
    return chapter.refs;
  }
  const linked = new Set(refIdsIn(textOf(chapter)));
  // a hunk the chapter lists by id (`hunks`) was named by the chapter, so it counts without a link
  return chapter.refs.filter((ref) => ref.hunk || linked.has(ref.id));
}

/** What the chapters point at, per file: the entries that tell all of it, and the line ranges of the pointers. */
export function pointersOf(
  chapters: Chapter[],
  diff: Map<string, DiffFile>,
  options: CoverageOptions,
) {
  const rels = [...diff.keys()];
  const found = {
    listed: new Set<string>(),
    whole: new Set<string>(),
    marked: new Set<string>(), // the entries that say "whole": true
    ranges: new Map<string, LineSpan[]>(rels.map((rel) => [rel, []])),
  };
  chapters.forEach((chapter, index) => {
    if (chapter.auto) {
      return; // the bridge's "Not in a chapter yet" tells nothing
    }
    const refs = countedRefs(chapter, index, options);
    pointFiles(found, chapter, refs, diff);
    pointRefs(found.ranges, refs);
    pointComments(found.ranges, chapter, rels);
  });
  return found;
}

type Pointers = Pick<ReturnType<typeof pointersOf>, 'listed' | 'whole' | 'marked'>;

function pointFiles(
  found: Pointers,
  chapter: Chapter,
  refs: Chapter['refs'],
  diff: Map<string, DiffFile>,
): void {
  for (const entry of chapter.files) {
    const file = diff.get(entry.rel);
    if (!file) {
      continue;
    }
    found.listed.add(entry.rel);
    const pointed = refs.some((ref) => ref.path === entry.rel && ref.start !== undefined);
    if (entry.whole) {
      found.marked.add(entry.rel);
    }
    if (entry.whole || (!pointed && coveredByListing(file, entry, chapter))) {
      found.whole.add(entry.rel);
    }
  }
}

function pointRefs(ranges: Map<string, LineSpan[]>, refs: Chapter['refs']): void {
  for (const ref of refs) {
    if (ref.start !== undefined) {
      ranges
        .get(ref.path)
        ?.push({ side: toSide(ref.side), start: ref.start, end: ref.end as number });
    }
  }
}

function pointComments(ranges: Map<string, LineSpan[]>, chapter: Chapter, rels: string[]): void {
  for (const comment of chapter.comments || []) {
    const rel = commentRel(comment, rels);
    if (rel) {
      const line = Number(comment.line);
      ranges.get(rel)?.push({ side: toSide(comment.side), start: line, end: line });
    }
  }
}

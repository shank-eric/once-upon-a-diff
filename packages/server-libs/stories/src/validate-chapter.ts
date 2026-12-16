import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { refIdsIn } from '@once-upon-a-diff/terms/line-refs';
import type { PlanChapter, PlanRef } from './chapters.ts';
import { offPageComments, offPageRefs } from './pointers.ts';
import { textOf } from './text-refs.ts';
import { isGone, prefixed, refListProblems, type PlanRefsOpts } from './validate-refs.ts';

export const keyText = (chapter: PlanChapter) =>
  typeof chapter.key === 'string' ? chapter.key.trim().slice(0, 200) : '';

/** The problem with a chapter's key (none, or one an earlier chapter has), or null; `byKey` takes a good key. */
export function keyProblem(
  chapter: PlanChapter,
  num: number,
  byKey: Map<string, number>,
): string | null {
  const key = keyText(chapter);
  if (!key) {
    return `chapter ${num} has no key`;
  }
  if (byKey.has(key)) {
    return `chapters ${byKey.get(key)} and ${num} share the key "${key}"`;
  }
  byKey.set(key, num);
  return null;
}

/** The ids a chapter's text links to (`ref:<id>`) that its refs do not have, as lines. */
function unlistedLinkProblems(
  chapter: PlanChapter,
  num: number,
  refs: PlanRef[],
  gone: Set<string>,
): string[] {
  const ids = new Set([...refs.map((ref) => String(ref.id ?? '')), ...gone]);
  const text = textOf({
    headline: chapter.headline || '',
    scenario: chapter.scenario || '',
    summary: chapter.summary || '',
    narrative: chapter.narrative || '',
  });
  return [...new Set(refIdsIn(text))]
    .filter((id) => !ids.has(id))
    .map((id) => `chapter ${num}: the text links to ref:${id}, which the chapter does not have`);
}

/** The ids of the served chapter's refs on a file the diff no longer has: a kept chapter's text may still link them (it shows as plain text). */
export function goneRefIds(
  served: PlanChapter | undefined,
  diff?: Map<string, DiffFile>,
): Set<string> {
  const refs = diff && Array.isArray(served?.refs) ? served.refs : [];
  return new Set(refs.filter((ref) => isGone(ref, diff!)).map((ref) => String(ref.id ?? '')));
}

/** The problems of a chapter's refs: the list itself (unless the chapter is kept as served), its places, and the text's links. A kept chapter's places are not checked against the diff. */
export function chapterRefsProblems(
  chapter: PlanChapter,
  num: number,
  { diff, pointers = true }: PlanRefsOpts,
  { isKept, gone }: { isKept: boolean; gone: Set<string> },
): string[] {
  const refs = chapter.refs;
  if (!Array.isArray(refs)) {
    return isKept
      ? []
      : [
          `chapter ${num} has no refs list: give it \`"refs": []\`, or the places its text links to`,
        ];
  }
  const listed = (chapter.files || []).map((entry) =>
    typeof entry === 'string' ? entry : entry.rel,
  );
  return [
    ...prefixed(`chapter ${num}`, refListProblems(refs, { files: listed, diff })),
    ...(diff && pointers && !isKept ? prefixed(`chapter ${num}`, offPageRefs(refs, diff)) : []),
    ...unlistedLinkProblems(chapter, num, refs, gone),
  ];
}

/** Why a comment's path is not one the diff names (the comment says it is a real, mapped one), or null. */
function commentPathProblem(
  comment: NonNullable<PlanChapter['comments']>[number],
  num: number,
  diff: Map<string, DiffFile>,
): string | null {
  const path = String(comment.path || '');
  const hasNoRealPath = !path || /^\(/.test(path);
  if (comment.carried || comment.unmapped || hasNoRealPath || diff.has(path)) {
    return null;
  }
  return `chapter ${num}: the comment on ${path}:${comment.line ?? ''} needs the file's full path, as the diff names it`;
}

/** The problems of a chapter's comments: on lines in no hunk (not for a kept chapter), and on a path the diff does not name. */
export function chapterCommentProblems(
  chapter: PlanChapter,
  num: number,
  isKept: boolean,
  { diff, pointers = true }: PlanRefsOpts,
): string[] {
  if (!diff) {
    return [];
  }
  const comments = chapter.comments || [];
  const offPage =
    pointers && !isKept
      ? offPageComments(comments, diff).map(
          (place) => `chapter ${num}: the comment on ${place} is on a line that is in no hunk`,
        )
      : [];
  const badPaths = comments.map((comment) => commentPathProblem(comment, num, diff));
  return [...offPage, ...badPaths.filter((line): line is string => line !== null)];
}

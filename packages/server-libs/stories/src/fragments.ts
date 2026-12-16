/*
 * Chapters written in parallel. A story with many chapters is published as a skeleton first. Each chapter's text is then
 * written by its own writer, who hands back a fragment (never chapters.json, never a publish):
 *
 *   {"key": "…", "narrative": "…", "answer": "…", "refs": [{"id": "load", "path": "…", "side": "R", "start": 40, "end": 58}],
 *    "comments": [{"path": "…", "line": 12, "body": "…"}]}
 *
 * mergeFragments lays the fragments onto the plan. A fragment fills a chapter only while that chapter has no narrative, so
 * a chapter that is written (kept by a rebuild, edited by hand, told since) is never overwritten and a second merge changes
 * nothing. Its refs join the chapter's (a ref with an id the chapter has is skipped when it is the same, refused when it is
 * not), and its comments go after any already there, without exact duplicates. A fragment is refused, and its chapter stays
 * unwritten, when it would not build the way the plan does (validate.ts chapterProblems): a ref or comment on a file the
 * chapter does not list, a comment without the file's full path or on a line that is not in the diff, or a link to a ref
 * the chapter does not have.
 *
 * Pure: the caller reads and writes the files (`once-upon story merge`, story-fragments.ts). `sliceOf` (fragment-slice.ts) is the writer's packet.
 */
import {
  entryOf,
  refOf,
  type Plan,
  type PlanChapter,
  type PlanComment,
  type PlanRef,
} from './chapters.ts';
import { readFragment, type ReadComment, type ReadFragment } from './fragment-read.ts';
import { chapterProblems } from './validate.ts';
import { lineInDiff } from './pointers.ts';
import { chapterKeyOf } from '@once-upon-a-diff/terms/chapters';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { toSide } from '@once-upon-a-diff/terms/line-refs';

/** Where a ref points, as text: its file and lines (or the file), never its label. */
function placeOf(ref: PlanRef): string {
  const { path, side, start, end } = refOf(ref);
  return start === undefined ? path : `${path} ${side}${start}-${end}`;
}

/** One drafted comment in a fragment or a plan. */

/** What `merge` did with one fragment. */
export interface FragmentOutcome {
  key: string;
  status: 'merged' | 'skipped' | 'rejected';
  why: string;
}

/** The chapter of `plan` that a fragment with this key fills, or why it fills none. */
function targetOf(
  plan: Plan,
  key: string,
): { index: number } | { status: 'rejected' | 'skipped'; why: string } {
  const found = (plan.chapters || [])
    .map((chapter, i) => (chapterKeyOf(chapter) === key ? i : -1))
    .filter((i) => i >= 0);
  if (!found.length) {
    return { status: 'rejected', why: 'no chapter has this key' };
  }
  if (found.length > 1) {
    return { status: 'rejected', why: `${found.length} chapters share this key` };
  }
  const target = plan.chapters![found[0]];
  if (target.since) {
    return {
      status: 'rejected',
      why: 'a "Since you read it" chapter is written in full, not merged',
    };
  }
  if (String(target.narrative || '').trim()) {
    return { status: 'skipped', why: 'the chapter already has its text' };
  }
  return { index: found[0] };
}

/** The first comment a chapter cannot take (a file it does not list, or a line not in the diff), as a reason. */
function commentProblem(
  chapter: PlanChapter,
  comments: ReadComment[],
  diff: Map<string, DiffFile>,
): string | null {
  const listed = (chapter.files || []).map((entry) => entryOf(entry).rel);
  const outside = comments.find(
    (comment) => comment.path !== '(general)' && !listed.includes(comment.path),
  );
  if (outside) {
    return `a comment is on ${outside.path}, which the chapter does not list (write the file's full path)`;
  }
  const offDiff = comments.find((comment) => {
    const file = comment.path === '(general)' ? null : diff.get(comment.path);
    return !!file && !lineInDiff(file, comment.line, comment.side);
  });
  return offDiff
    ? `the comment on ${offDiff.path}:${offDiff.line} is not on a line in the diff`
    : null;
}

/** The comments a chapter has, then the fragment's that it does not already have (same place, side and text). */
function withFreshComments(
  existing: PlanComment[],
  comments: ReadComment[],
): { all: PlanComment[]; fresh: PlanComment[] } {
  const sideOf = (comment: { side?: string }) => toSide(comment.side);
  const sameAs = (known: PlanComment, comment: PlanComment) =>
    (known.path || '(general)') === comment.path &&
    sideOf(known) === sideOf(comment) &&
    Number(known.line || 0) === Number(comment.line || 0) &&
    String(known.body || '').trim() === String(comment.body || '').trim();
  const fresh: PlanComment[] = [];
  for (const comment of comments) {
    if (![...existing, ...fresh].some((known) => sameAs(known, comment))) {
      fresh.push(comment);
    }
  }
  return { all: [...existing, ...fresh], fresh };
}

/** The chapter's refs plus the fragment's, and the reason for a clash when one id points at two places. */
function withFragmentRefs(
  existing: PlanRef[],
  incoming: PlanRef[],
): { refs: PlanRef[]; clash: string | null } {
  const refs = [...existing];
  let clash: string | null = null;
  for (const ref of incoming) {
    const known = refs.find((one) => one.id === ref.id);
    if (!known) {
      refs.push(ref);
    } else if (placeOf(known) !== placeOf(ref)) {
      // the same id and place is the planned ref again (its label may differ or be left out): the chapter's stays
      clash = `ref "${String(ref.id)}" is already in the chapter on ${placeOf(known)}, and the fragment has it on ${placeOf(ref)}`;
    }
  }
  return { refs, clash };
}

/** The plan with the fragment laid on its chapter, or the reason the chapter would not build with it. */
function laidOn(
  plan: Plan,
  index: number,
  fragment: ReadFragment,
  diff: Map<string, DiffFile>,
): { plan: Plan; fresh: number } | { problem: string } {
  const next: Plan = structuredClone(plan);
  const chapter = next.chapters![index];
  chapter.narrative = fragment.narrative;
  const { all, fresh } = withFreshComments(
    Array.isArray(chapter.comments) ? chapter.comments : [],
    fragment.comments,
  );
  chapter.comments = all;
  const { refs, clash } = withFragmentRefs(
    Array.isArray(chapter.refs) ? chapter.refs : [],
    fragment.refs,
  );
  chapter.refs = refs;
  const problem =
    clash || chapterProblems({ chapters: [{ ...chapter, key: fragment.key }] }, { diff })[0];
  if (problem) {
    return { problem: problem.replace(/^chapter 1: /, '') };
  }
  if (fragment.answer) {
    chapter.answer = fragment.answer;
  }
  return { plan: next, fresh: fresh.length };
}

/**
 * Lays each fragment on the plan, in order, and says what happened to each. Returns a new plan (the input is not changed);
 * it is the same as the input, content for content, when nothing merged.
 */
export function mergeFragments(
  plan: Plan,
  fragments: unknown[],
  diff: Map<string, DiffFile>,
): { plan: Plan; outcomes: FragmentOutcome[] } {
  let current: Plan = structuredClone(plan);
  const outcomes: FragmentOutcome[] = [];
  for (const raw of fragments) {
    const fragment = readFragment(raw);
    if (!fragment.ok) {
      outcomes.push({ key: fragment.key, status: 'rejected', why: fragment.why });
      continue;
    }
    const { key } = fragment;
    const target = targetOf(current, key);
    if (!('index' in target)) {
      outcomes.push({ key, ...target });
      continue;
    }
    const offered = commentProblem(current.chapters![target.index], fragment.comments, diff);
    const laid = offered ? { problem: offered } : laidOn(current, target.index, fragment, diff);
    if ('problem' in laid) {
      outcomes.push({ key, status: 'rejected', why: laid.problem });
      continue;
    }
    current = laid.plan;
    outcomes.push({
      key,
      status: 'merged',
      why: `${fragment.narrative.split(/\s+/).length} words, ${laid.fresh} comments`,
    });
  }
  return { plan: current, outcomes };
}

export { sliceOf, numberedHunk, type Points } from './fragment-slice.ts';

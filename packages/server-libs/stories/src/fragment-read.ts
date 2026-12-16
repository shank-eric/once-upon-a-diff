/*
 * Reading a fragment a chapter's writer handed back: its fields checked and cleaned, or the reason it is not one.
 */
import type { PlanComment, PlanRef } from './chapters.ts';

/** A drafted comment that is checked: on a file (with its line) or general (path `(general)`, line 0). */
export type ReadComment = PlanComment & { path: string; line: number; body: string };

/** What `readFragment` returns for a fragment it accepts. */
export interface ReadFragment {
  ok: true;
  key: string;
  narrative: string;
  answer: string | null;
  refs: PlanRef[];
  comments: ReadComment[];
}

/** The trimmed text of a field, or '' when it is not a string. */
function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** One comment of a fragment, checked and cleaned, or the reason it is not one. */
function readComment(item: unknown): ReadComment | string {
  const comment = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
  const body = trimmed(comment.body);
  if (!body) {
    return 'a comment has no body';
  }
  const path = trimmed(comment.path);
  const line = Number(comment.line);
  if (path && (!Number.isInteger(line) || line < 1)) {
    return `the comment on ${path} has no line`;
  }
  return {
    path: path || '(general)',
    line: path ? line : 0,
    body,
    ...(comment.side === 'L' ? { side: 'L' } : {}),
  };
}

/** The first thing wrong with a fragment's `comments` and `refs` fields' shape, if anything. */
function listProblem(fragment: Record<string, unknown>): string | null {
  if (fragment.comments !== undefined && !Array.isArray(fragment.comments)) {
    return 'comments is not a list';
  }
  if (fragment.refs !== undefined && !Array.isArray(fragment.refs)) {
    return 'refs is not a list';
  }
  return null;
}

const listOf = (value: unknown): unknown[] => (value as unknown[]) || [];

const refOfItem = (item: unknown): PlanRef =>
  item && typeof item === 'object' ? (item as PlanRef) : ({} as PlanRef);

/** The comments of a fragment, checked and cleaned, or the reason the first bad one is not one. */
function readComments(items: unknown[]): ReadComment[] | string {
  const comments: ReadComment[] = [];
  for (const item of items) {
    const comment = readComment(item);
    if (typeof comment === 'string') {
      return comment;
    }
    comments.push(comment);
  }
  return comments;
}

/** The fragment's fields checked and cleaned, or the reason it is not one. */
export function readFragment(raw: unknown): ReadFragment | { ok: false; key: string; why: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, key: '', why: 'not a JSON object' };
  }
  const fragment = raw as Record<string, unknown>;
  const key = trimmed(fragment.key);
  if (!key) {
    return { ok: false, key: '', why: 'has no key' };
  }
  const narrative = trimmed(fragment.narrative);
  const why = narrative ? listProblem(fragment) : 'has no narrative';
  if (why) {
    return { ok: false, key, why };
  }
  const refs = listOf(fragment.refs).map(refOfItem);
  const comments = readComments(listOf(fragment.comments));
  if (typeof comments === 'string') {
    return { ok: false, key, why: comments };
  }
  return { ok: true, key, narrative, answer: trimmed(fragment.answer) || null, refs, comments };
}

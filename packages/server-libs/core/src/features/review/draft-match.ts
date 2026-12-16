/** Which posted comment a drafted one is: the same file within a few lines, with text alike enough (drafts get edited before posting). */
import { createHash } from 'node:crypto';

/** A drafted comment, or a comment on GitHub, as the matching reads it. */
export interface CommentLike {
  path?: string | null;
  line?: number | string | null;
  original_line?: number | null;
  body?: string | null;
}

const LINE_SLACK = 3;
const SIMILAR = 0.75; // drafts get edited before posting: a lightly reworded real one scored 0.80 against its draft

export const draftKey = (comment: CommentLike): string =>
  createHash('sha1')
    .update(`${comment.path || ''}\n${Number(comment.line) || 0}\n${normalize(comment.body)}`)
    .digest('hex')
    .slice(0, 12);

function normalize(text: unknown): string {
  return String(text || '')
    .toLowerCase()
    .replace(/```[a-z]*\n?/g, ' ')
    .replace(/[`*_>#~[\]()]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const grams = (text: string) => {
  const counts = new Map<string, number>();
  for (let i = 0; i < text.length - 2; i++) {
    const gram = text.slice(i, i + 3);
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  return counts;
};

const oneHoldsOther = (left: string, right: string) =>
  (left.length > 20 && right.includes(left)) || (right.length > 20 && left.includes(right));

/** 0..1: Dice similarity of character trigrams, or 1 when one text contains the other. */
export function similarity(first: unknown, second: unknown): number {
  const left = normalize(first);
  const right = normalize(second);
  if (!left || !right) {
    return 0;
  }
  if (left === right || oneHoldsOther(left, right)) {
    return 1;
  }
  const leftGrams = grams(left);
  const rightGrams = grams(right);
  let both = 0;
  for (const [gram, count] of leftGrams) {
    both += Math.min(count, rightGrams.get(gram) || 0);
  }
  const total =
    [...leftGrams.values()].reduce((sum, count) => sum + count, 0) +
    [...rightGrams.values()].reduce((sum, count) => sum + count, 0);
  return total ? (2 * both) / total : 0;
}

export const isGeneral = (comment: CommentLike) =>
  !Number(comment.line) || /^\(/.test(comment.path || '') || !comment.path;
const samePath = (draft: string, posted: string) =>
  draft === posted || posted.endsWith('/' + draft) || draft.endsWith('/' + posted);

function isNearby(draft: CommentLike, posted: CommentLike): boolean {
  if (isGeneral(draft) !== !posted.path) {
    return false;
  }
  if (!posted.path) {
    return true;
  }
  if (!samePath(draft.path as string, posted.path)) {
    return false;
  }
  const line = Number(posted.line || posted.original_line || 0);
  return !(line && Math.abs(line - Number(draft.line)) > LINE_SLACK);
}

/** The best match for a draft among comments [{path, line, body, ...}], or null. */
export function bestMatch<C extends CommentLike>(
  draft: CommentLike,
  comments: C[],
): (C & { score: number }) | null {
  let best: (C & { score: number }) | null = null;
  for (const posted of comments) {
    if (!isNearby(draft, posted)) {
      continue;
    }
    const score = similarity(draft.body, posted.body);
    if (score >= SIMILAR && (!best || score > best.score)) {
      best = { ...posted, score };
    }
  }
  return best;
}

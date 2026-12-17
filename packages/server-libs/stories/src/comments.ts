/** A PR story's folder is a copy the next render overwrites, so the comment goes to both it and the `source` folder named in meta.json. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import type { DraftComment } from '@once-upon-a-diff/contracts/types';
import type { StoryMeta } from './types.ts';
import type { Plan } from './chapters.ts';

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

type Draft = { path?: unknown; line?: unknown; body?: unknown };

function commentOf({ path: rel, line, body }: Draft): DraftComment {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) {
    throw fail(400, 'the comment body is empty');
  }
  if (text.length > 20000) {
    throw fail(400, 'the comment body is too long');
  }
  return {
    path: typeof rel === 'string' && rel.trim() ? rel.trim().slice(0, 1000) : '(general)',
    line: Number.isInteger(Number(line)) && Number(line) > 0 ? Number(line) : 0,
    body: text,
  };
}

function planFiles(dir: string, meta: StoryMeta | null): string[] {
  const targets = [path.join(dir, 'chapters.json')];
  const src = meta && meta.source ? path.join(meta.source, 'chapters.json') : null;
  if (src && existsSync(src) && path.resolve(src) !== path.resolve(targets[0])) {
    targets.push(src);
  }
  return targets;
}

type Outcome = 'skipped' | 'duplicate' | 'written';

function putComment(
  file: string,
  chapter: unknown,
  comment: DraftComment,
  first: boolean,
): Outcome {
  const step = Number(chapter);
  const plan: Plan = JSON.parse(readFileSync(file, 'utf8'));
  const target = Array.isArray(plan.chapters) ? plan.chapters[step - 1] : null;
  if (!Number.isInteger(step) || !target) {
    if (first) {
      throw fail(400, `no chapter ${chapter} (the story has ${(plan.chapters || []).length})`);
    }
    return 'skipped'; // the source copy doesn't match; leave it alone
  }
  target.comments = Array.isArray(target.comments) ? target.comments : [];
  const dup = target.comments.some(
    (existing) =>
      existing.path === comment.path &&
      Number(existing.line || 0) === comment.line &&
      String(existing.body).trim() === comment.body,
  );
  if (dup) {
    return 'duplicate';
  }
  target.comments.push(comment);
  writeJsonAtomic(file, plan);
  return 'written';
}

export function addComment(
  dir: string,
  meta: StoryMeta | null,
  { chapter, ...draft }: Draft & { chapter: unknown },
): { chapter: number; comment: DraftComment; added: boolean; files: string[] } {
  const comment = commentOf(draft);
  let added = false;
  const files: string[] = [];
  planFiles(dir, meta).forEach((file, i) => {
    const outcome = putComment(file, chapter, comment, i === 0);
    if (outcome === 'skipped') {
      return;
    }
    added = added || (outcome === 'written' && i === 0);
    files.push(file);
  });
  return { chapter: Number(chapter), comment, added, files };
}

/*
 * What a rebuild carries over to the re-told chapters: dropped drafts, questions and reads.
 */
import { entryOf, refOf } from './chapters.ts';
import { chapterKeyOf } from '@once-upon-a-diff/terms/chapters';
import { sidesOf } from './hunk-coverage.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import type { Plan, PlanChapter, PlanComment } from './chapters.ts';
import { toSide } from '@once-upon-a-diff/terms/line-refs';

const isGeneral = (comment: PlanComment) =>
  !(Number(comment.line) > 0) || /^\(/.test(comment.path || '');
const commentId = (comment: PlanComment) =>
  `${comment.path || ''}\n${Number(comment.line) || 0}\n${String(comment.body || '').trim()}`;

/** Is the comment's line inside one of the file's hunks (context included), on its side? */
function onDiffLine(file: DiffFile, comment: PlanComment): boolean {
  const side = toSide(comment.side);
  const line = Number(comment.line);
  return file.hunks.some((hunk) => {
    const range = sidesOf(hunk)[side];
    return line >= range.start && line <= range.end;
  });
}

/** The re-told chapter a comment belongs in now: index into after.chapters. */
function homeOf(
  after: Plan,
  from: number,
  { oldKey, rel, comment }: { oldKey: string; rel: string | null; comment: PlanComment },
): number {
  const retold = (after.chapters as PlanChapter[])
    .map((chapter, index) => ({ chapter, index }))
    .slice(from - 1);
  type Retold = (typeof retold)[number];
  const entriesOf = ({ chapter }: Retold) => (chapter.files || []).map(entryOf);
  const lists = (candidate: Retold) =>
    !!rel && entriesOf(candidate).some((entry) => entry.rel === rel);
  const sameKey = retold.find(({ chapter }) => chapterKeyOf(chapter) === oldKey);
  if (sameKey && (!rel || lists(sameKey))) {
    return sameKey.index;
  }
  const byLines = rel && !isGeneral(comment) ? retold.find(pointsAtLine(rel, comment)) : undefined;
  if (byLines) {
    return byLines.index;
  }
  const listing = retold.find(lists);
  if (listing) {
    return listing.index;
  }
  return (sameKey || retold[0]).index;
}

/** Whether a chapter has a ref on `rel` that spans the comment's line, on its side. */
const pointsAtLine =
  (rel: string, comment: PlanComment) =>
  ({ chapter }: { chapter: PlanChapter }): boolean => {
    const line = Number(comment.line);
    const side = toSide(comment.side);
    return (chapter.refs || [])
      .map(refOf)
      .some(
        (ref) =>
          ref.path === rel &&
          ref.start !== undefined &&
          ref.side === side &&
          line >= ref.start &&
          line <= (ref.end as number),
      );
  };

/**
 * Keeps the drafts of the re-told chapters (from `from` on) that the new chapters dropped. Changes `after` in place.
 * A general draft, or a line draft whose line is still in the diff, is `carried` to the chapter that tells it now;
 * a line draft whose file or line has left the diff is kept too, `unmapped`, for the reviewer to check.
 */
export function carryDrafts(
  before: Plan,
  after: Plan,
  diff: Map<string, DiffFile>,
  from = 1,
): { carried: number; unmapped: number } {
  const present = new Set(
    (after.chapters || []).flatMap((chapter) => (chapter.comments || []).map(commentId)),
  );
  const counts = { carried: 0, unmapped: 0 };
  if (!hasChapterFrom(after, from)) {
    return counts;
  }
  for (const chapter of (before.chapters || []).slice(from - 1)) {
    for (const comment of chapter.comments || []) {
      const id = commentId(comment);
      if (present.has(id)) {
        continue;
      }
      present.add(id);
      const maps = carryComment(after, diff, from, { oldKey: chapterKeyOf(chapter), comment });
      counts[maps ? 'carried' : 'unmapped'] += 1;
    }
  }
  return counts;
}

const hasChapterFrom = (plan: Plan, from: number): boolean =>
  (plan.chapters || []).length >= Math.max(from, 1);

/** Puts one dropped draft on the chapter that tells it now, marked `carried` or, when its line left the diff, `unmapped`; says which. */
function carryComment(
  after: Plan,
  diff: Map<string, DiffFile>,
  from: number,
  { oldKey, comment }: { oldKey: string; comment: PlanComment },
): boolean {
  const rel = isGeneral(comment) || !diff.has(comment.path || '') ? null : (comment.path as string);
  const maps = isGeneral(comment) || (!!rel && onDiffLine(diff.get(rel) as DiffFile, comment));
  const target = (after.chapters as PlanChapter[])[homeOf(after, from, { oldKey, rel, comment })];
  target.comments = Array.isArray(target.comments) ? target.comments : [];
  const { carried, unmapped, ...draft } = comment;
  target.comments.push({ ...draft, ...(maps ? { carried: true } : { unmapped: true }) });
  return maps;
}

/**
 * Where each question asked on a re-told chapter shows now: {<question id>: step}, 0 for the Overview (which shows
 * every question). A question is read on the chapter its `chapter_key` names, else on its `step`. The chapter with the same key while it still lists the question's file, else the first re-told
 * one that does, else the one with the same key.
 */
export function questionMoves(
  questions: {
    id: string;
    step: number | null;
    file: string | null;
    chapter_key?: string | null;
  }[],
  before: Plan,
  after: Plan,
  from = 1,
): Record<string, number> {
  const moves: Record<string, number> = {};
  const now = (after.chapters || []).map((chapter, index) => ({ chapter, step: index + 1 }));
  for (const question of questions) {
    const step = stepOfQuestion(question, before);
    if (!(step >= from)) {
      continue;
    }
    const target = questionTarget(question, (before.chapters || [])[step - 1], now, from);
    if (target !== step) {
      moves[question.id] = target;
    }
  }
  return moves;
}

/** The chapter a question is on in `before`: the one its key names (an update can insert chapters first, which leaves `step` stale), else `step`. */
function stepOfQuestion(
  question: { step: number | null; chapter_key?: string | null },
  before: Plan,
): number {
  const keyed = question.chapter_key
    ? (before.chapters || []).findIndex((chapter) => chapterKeyOf(chapter) === question.chapter_key)
    : -1;
  return keyed >= 0 ? keyed + 1 : Number(question.step);
}

/** The step a question moves to: the same chapter while it still tells the question's file, else the first re-told one that does, else the one with the same key. */
function questionTarget(
  question: { file: string | null },
  old: PlanChapter | undefined,
  now: { chapter: PlanChapter; step: number }[],
  from: number,
): number {
  const sameKey = old && now.find(({ chapter }) => chapterKeyOf(chapter) === chapterKeyOf(old));
  const tellsFile = ({ chapter }: { chapter: PlanChapter }) =>
    (chapter.files || []).some((entry) => entryOf(entry).rel === question.file);
  const file = question.file ? now.slice(from - 1).find(tellsFile) : null;
  const keep = sameKey && (!question.file || tellsFile(sameKey)) ? sameKey : null;
  return (keep || file || sameKey || { step: 0 }).step;
}

/**
 * The read records to set aside: the keys of chapters the rebuild re-told with a different set of files. A chapter
 * kept as it was, or re-told over the same files, keeps its read.
 */
export function readsToRetire(reads: Record<string, unknown>, before: Plan, after: Plan): string[] {
  const filesOf = (chapter: PlanChapter) =>
    (chapter.files || [])
      .map((entry) => entryOf(entry).rel)
      .sort()
      .join('\n');
  const old = new Map((before.chapters || []).map((chapter) => [chapterKeyOf(chapter), chapter]));
  return (after.chapters || [])
    .filter((chapter) => {
      const key = chapterKeyOf(chapter);
      return reads[key] && (!old.has(key) || filesOf(old.get(key)!) !== filesOf(chapter));
    })
    .map(chapterKeyOf);
}

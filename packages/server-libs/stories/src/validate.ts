/*
 * What a chapters.json must be to be published (a plan told now):
 *
 *   key       every chapter has one, unique in the story. The bridge assigns it when a chapter has none (assignKeys), from
 *             its title as the panel always derived it, and the author keeps it from then on.
 *   refs      every chapter has a `refs` list (an empty one is fine): [{id, path, side, start, end, label}], each on a
 *             file the chapter lists. The text links to one as `[text](ref:<id>)`, and only a ref id links anything.
 *   comments  a drafted comment's `path` is the file's full path in the diff.
 *   overview  the story map belongs in `overview`, never ahead of a chapter's own heading. The overview, summary and plan
 *             link by the plan's own `refs`, which may be on any file of the story.
 *
 * chapterProblems lists what is wrong, one line each. A chapter with no `refs` that is exactly the one already published
 * (a rebuild keeps chapters 1..N-1 byte for byte) is accepted: it is read as an older story's.
 */
import { chapterKeyOf } from '@once-upon-a-diff/terms/chapters';
import { refIdsIn } from '@once-upon-a-diff/terms/line-refs';
import { entryOf } from './chapters.ts';
import { offPageRefs } from './pointers.ts';
import { chapterShotProblems, storyShotProblems } from './story-shots.ts';
import {
  chapterCommentProblems,
  chapterRefsProblems,
  goneRefIds,
  keyProblem,
  keyText,
} from './validate-chapter.ts';
import { isGone, linkedRefProblems, prefixed, type PlanRefsOpts } from './validate-refs.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import type { Plan, PlanChapter } from './chapters.ts';

export { answerRefs } from './validate-refs.ts';

/** JSON with sorted keys, so two chapters compare by content whatever order their keys were written in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Gives every chapter with no key one: its title without "Chapter N:", lower-cased (what the panel has always used, so
 * what a reviewer read stays read), numbered " 2", " 3" when another chapter has it, `chapter-N` with no title.
 * Changes the plan in place and returns the keys it set.
 */
export function assignKeys(plan: Plan): string[] {
  const chapters = plan.chapters || [];
  const taken = new Set(chapters.map(keyText).filter(Boolean));
  const set: string[] = [];
  chapters.forEach((chapter, index) => {
    if (keyText(chapter)) {
      return;
    }
    const base = chapterKeyOf({ title: chapter.title }) || `chapter-${index + 1}`;
    let key = base;
    for (let copy = 2; taken.has(key); copy++) {
      key = `${base} ${copy}`;
    }
    taken.add(key);
    chapter.key = key;
    set.push(key);
  });
  return set;
}

/** The plan's own text, which links by the plan's `refs`: its overview, summary and plan. */
const overviewText = (plan: Plan) =>
  [plan.overview, plan.summary, plan.plan].filter(Boolean).join('\n\n');

export const withoutKey = ({ key: _key, ...rest }: PlanChapter) => rest;

/** The chapter without its refs and files on a file the diff no longer has: what a kept chapter may lose. */
export function withoutGoneFiles(chapter: PlanChapter, diff: Map<string, DiffFile>): PlanChapter {
  return {
    ...chapter,
    ...(Array.isArray(chapter.refs)
      ? { refs: chapter.refs.filter((ref) => !isGone(ref, diff)) }
      : {}),
    ...(Array.isArray(chapter.files)
      ? { files: chapter.files.filter((entry) => diff.has(entryOf(entry).rel)) }
      : {}),
  };
}

/**
 * Which of the plan's chapters are kept: exactly the served chapter of the same key, key aside. A kept chapter is text
 * nobody touched in this telling, so a rule added since it was written does not apply to it. With the diff, a chapter that
 * only lost its refs and files on a file the diff no longer has is kept too.
 */
export function keptChapters(
  plan: Plan,
  served?: Plan | null,
  diff?: Map<string, DiffFile>,
): boolean[] {
  const before = new Map(
    (served?.chapters || []).map((chapter) => [
      chapterKeyOf(chapter),
      [
        canonical(withoutKey(chapter)),
        ...(diff ? [canonical(withoutKey(withoutGoneFiles(chapter, diff)))] : []),
      ],
    ]),
  );
  return (plan.chapters || []).map(
    (chapter) =>
      before.get(chapterKeyOf(chapter))?.includes(canonical(withoutKey(chapter))) ?? false,
  );
}

/** A story map in a narrative, ahead of the chapter's own `### Chapter N` heading. */
function storyMapIn(narrative: string): boolean {
  const heading = /^#{1,6}\s+Chapter\s+\d+\b/m.exec(narrative);
  const before = heading ? narrative.slice(0, heading.index) : '';
  return !!before.trim() && /story map/i.test(before);
}

/** Whether the served plan has this overview text and refs, so this telling did not touch them. */
const overviewUnchanged = (plan: Plan, served?: Plan | null): boolean =>
  !!served &&
  overviewText(served) === overviewText(plan) &&
  canonical(served.refs) === canonical(plan.refs);

/** Whether the served plan has this overview text and no refs list, so the overview is kept as it was written. */
const overviewKeptWithoutList = (plan: Plan, served?: Plan | null): boolean =>
  !!served && overviewText(served) === overviewText(plan) && !Array.isArray(served.refs);

/** A plan whose overview text links to places needs a refs list, unless the served plan has the same overview. */
const overviewListProblems = (plan: Plan, served?: Plan | null): string[] =>
  overviewText(plan) && !Array.isArray(plan.refs) && !overviewKeptWithoutList(plan, served)
    ? ['the overview has no refs list: give the plan `"refs": []`, or the places its text links to']
    : [];

/** The problems of the overview's refs and of its links to them, when it has a list or links. */
const overviewLinkProblems = (plan: Plan, diff?: Map<string, DiffFile>): string[] => {
  const overview = overviewText(plan);
  return Array.isArray(plan.refs) || refIdsIn(overview).length
    ? prefixed('the overview', linkedRefProblems(plan.refs || [], overview, { diff }))
    : [];
};

/** The problems of the plan's own text and refs (the overview). */
function overviewProblems(plan: Plan, { diff, served, pointers = true }: PlanRefsOpts): string[] {
  const placesChecked = !!diff && pointers && !overviewUnchanged(plan, served);
  return [
    ...overviewListProblems(plan, served),
    ...overviewLinkProblems(plan, diff),
    ...(placesChecked ? prefixed('the overview', offPageRefs(plan.refs || [], diff!)) : []),
  ];
}

/**
 * The problems of a plan, as lines naming the chapter. diff: the diff the story tells (comment paths are checked against
 * it). served: the plan already published, whose chapters may stay as they are. pointers: whether a ref or a comment on lines
 * in no hunk is a problem (not for a chapter equal to the served one); the story check reports those itself, so it asks for none.
 */
export function chapterProblems(plan: Plan, opts: PlanRefsOpts = {}): string[] {
  const kept = keptChapters(plan, opts.served, opts.diff);
  const servedByKey = new Map((opts.served?.chapters || []).map((one) => [chapterKeyOf(one), one]));
  const byKey = new Map<string, number>();
  const perChapter = (plan.chapters || []).flatMap((chapter, index) => {
    const num = index + 1;
    const key = keyProblem(chapter, num, byKey);
    const isKept = kept[index] ?? false;
    return [
      ...(key ? [key] : []),
      ...chapterRefsProblems(chapter, num, opts, {
        isKept,
        gone: isKept ? goneRefIds(servedByKey.get(chapterKeyOf(chapter)), opts.diff) : new Set(),
      }),
      ...chapterCommentProblems(chapter, num, isKept, opts),
      ...chapterShotProblems(chapter, num, opts.shotsOf),
      ...(storyMapIn(String(chapter.narrative || ''))
        ? [`chapter ${num}'s narrative opens with a story map: put it in \`overview\``]
        : []),
    ];
  });
  return [
    ...overviewProblems(plan, opts),
    ...perChapter,
    ...storyShotProblems(plan.chapters || []),
  ];
}

/**
 * Readies a plan for publishing: gives its chapters their keys (assignKeys) and refuses it, with every problem, unless
 * chapterProblems finds none. Returns the keys it assigned, so the caller can write them back to the author's file.
 */
export function readyPlan(
  plan: Plan,
  opts: { diff?: Map<string, DiffFile>; served?: Plan | null; shotsOf?: string } = {},
): string[] {
  const assigned = assignKeys(plan);
  const problems = chapterProblems(plan, opts);
  if (problems.length) {
    throw new Error(`chapters.json can't be published:\n  - ${problems.join('\n  - ')}`);
  }
  return assigned;
}

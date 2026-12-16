/*
 * How good a built story is, as checks over its chapters.json and the diff it tells (the story evals, packages/server-libs/stories/scripts).
 * Pure: it reads a plan and a parsed diff and returns findings, so `yarn test` runs it over recorded stories and the eval
 * runner runs it over a fresh model telling.
 *
 * Two levels. `fail` is something the panel or the reviewer would trip over: a file or hunk no chapter tells, a ref that
 * points where the page has no lines, a chapter that does not open or close as the skill says, far too many files in one
 * journey step. `warn` is a measure the skill gives as a target (≈300 words, ≈8 files, 2-4 refs): reported, never failing.
 *
 * What the build gate (`once-upon story build`, story-build.ts) already refuses is checked here again by the same functions
 * (chapterProblems, uncoveredHunks, unfinishedPartials) or, for placement, by the gate's own rule: a file in no
 * chapter, a name not in the diff.
 */
import { createHash } from 'node:crypto';
import type { Chapter, DiffFile } from '@once-upon-a-diff/contracts/types';
import { chaptersOf, type Plan, type PlanRef } from './chapters.ts';
import { offPageComments, offPageRefs } from './pointers.ts';
import { partialMessage, unfinishedPartials } from './gate.ts';
import { BIG_HUNK_LINES, WHOLE_WARN_LINES, thinHunks, uncoveredHunks } from './hunk-coverage.ts';
import { lintTextRefs } from './text-refs.ts';
import { chapterProblems, keptChapters } from './validate.ts';
import { expandHunks } from './hunk-ids.ts';
import { commitOfChapter } from './commit-owner.ts';
import { commitProblems, type HunkOwners } from './commit-hunks.ts';
import { fail, named, panelNumbers, warn, type Finding } from './finding.ts';
import { lengthFindings } from './quality-length.ts';
import { shapeFindings } from './quality-shape.ts';

export { wordCount } from './finding.ts';
export type { Check, Finding, Kind } from './finding.ts';

type CoverageOptions = { linked: boolean; kept: boolean[] };

/** Where each chapter's files, parts and numbers stand: placement, partials. */
function placementFindings(plan: Plan, diff: Map<string, DiffFile>): Finding[] {
  const out: Finding[] = [];
  const rels = [...diff.keys()];
  const chapters = chaptersOf(plan);
  const numbers = panelNumbers(chapters);
  const placed = new Set<string>();
  chapters.forEach((chapter, index) => {
    for (const entry of chapter.files) {
      if (!diff.has(entry.rel)) {
        out.push(fail('placement', `${entry.rel} is not in the diff`, numbers[index]));
        continue;
      }
      placed.add(entry.rel);
    }
  });
  const missing = rels.filter((rel) => !placed.has(rel));
  if (missing.length) {
    out.push(fail('placement', `${missing.length} files are in no chapter: ${missing.join(', ')}`));
  }
  for (const { rel, index } of unfinishedPartials(chapters, diff)) {
    out.push(fail('partials', partialMessage(rel, named(numbers[index])), numbers[index]));
  }
  return out;
}

/** Every ref and comment of the story points at lines the page shows (a hunk, on the side it names). */
function pointerFindings(plan: Plan, diff: Map<string, DiffFile>): Finding[] {
  const out: Finding[] = [];
  const refFindings = (refs: PlanRef[], owner: string, chapter?: number) => {
    for (const line of offPageRefs(refs, diff)) {
      out.push(fail('refs', `${owner}: ${line}`, chapter));
    }
  };
  const chapters = chaptersOf(plan);
  const numbers = panelNumbers(chapters);
  refFindings(plan.refs || [], 'the overview');
  (plan.chapters || []).forEach((chapter, index) =>
    refFindings(chapter.refs || [], named(numbers[index]), numbers[index]),
  );
  chapters.forEach((chapter, index) => {
    for (const place of offPageComments(chapter.comments, diff)) {
      out.push(
        fail('comments', `the comment on ${place} is on a line that is in no hunk`, numbers[index]),
      );
    }
  });
  return out;
}

/** The findings of chapters that tell one commit each: a hunk in the wrong commit's chapter, a part of a commit's hunk with no ref in its chapter. */
function commitFindings(
  plan: Plan,
  chapters: Chapter[],
  diff: Map<string, DiffFile>,
  { owners, options }: { owners: HunkOwners | null | undefined; options: CoverageOptions },
): Finding[] {
  if (!(plan.chapters || []).some((chapter) => commitOfChapter(chapter) !== undefined)) {
    return [];
  }
  if (!owners) {
    return [
      warn(
        'hunk-commit',
        'chapters name a commit but no checkout was given to read the commits from (pass --repo --base --head): hunks are not checked by commit',
      ),
    ];
  }
  const { wrong, missing } = commitProblems(plan, chapters, diff, { owners, options });
  return [
    ...wrong.map((one) => fail('hunk-commit', `chapter ${one.chapter}: ${one.line}`, one.chapter)),
    ...missing.map((one) => fail('hunks', `chapter ${one.chapter}: ${one.line}`, one.chapter)),
  ];
}

/**
 * Everything wrong or worth a look in a story, fails first. served: the plan already published, whose unchanged (kept)
 * chapters count every ref and are left alone by the chapter rules, as a rebuild's vet does. owners: who made each hunk
 * (commit-hunks.ts), for a story whose chapters say which `commit` they tell; without it those chapters are not checked
 * by commit (a warning says so).
 */
export function storyFindings(
  given: Plan,
  diff: Map<string, DiffFile>,
  served?: Plan | null,
  owners?: HunkOwners | null,
): Finding[] {
  // a chapter's `hunks` ids are read as the refs they become at build (a copy: this only reads)
  const plan = structuredClone(given);
  const hunked = expandHunks(plan, diff, owners || undefined);
  const chapters = chaptersOf(plan);
  const kept = keptChapters(plan, served);
  const findings: Finding[] = [
    ...placementFindings(plan, diff),
    ...commitFindings(plan, chapters, diff, { owners, options: { linked: true, kept } }),
    ...uncoveredHunks(chapters, diff, { linked: true, kept }).map((file) =>
      fail(
        'hunks',
        `${file.rel}: no chapter points at ${file.hunks.map((hunk) => hunk.ref).join(', ')} (a ref counts when the chapter's text links it: [text](ref:id))`,
      ),
    ),
    ...thinHunks(chapters, diff, { linked: true, kept }).map((place) =>
      place.kind === 'whole'
        ? warn(
            'hunks',
            `${place.rel} is told whole in one chapter though it has ${place.lines} changed lines (over ${WHOLE_WARN_LINES})`,
            undefined,
            'thin-whole',
          )
        : warn(
            'hunks',
            `${place.ref} is ${place.lines} lines and the chapter's refs cover ${place.covered} of them (under a tenth; hunks of ${BIG_HUNK_LINES}+ lines need refs across them)`,
            undefined,
            'thin-hunk',
          ),
    ),
    ...hunked.problems.map((line) => fail('plan', line)),
    ...chapterProblems(plan, { diff, served, pointers: false }).map((line) => fail('plan', line)),
    ...pointerFindings(plan, diff),
    ...lengthFindings(plan, diff),
    ...shapeFindings(plan),
    ...lintTextRefs(plan).map((line) => warn('links', line)),
  ];
  return [
    ...findings.filter((finding) => finding.level === 'fail'),
    ...findings.filter((finding) => finding.level === 'warn'),
  ];
}

/**
 * The story rules the eval sends the model: SKILL.md's step 2 (plan chapters) and "How the story sounds". Throws when a
 * heading was renamed and a slice came back empty, so the eval never runs on a prompt with the rules missing.
 */
export function storyRulesOf(skill: string): string {
  const between = (from: RegExp, until: RegExp) => {
    const start = from.exec(skill);
    const end = start ? until.exec(skill.slice(start.index + 1)) : null;
    return start && end ? skill.slice(start.index, start.index + 1 + end.index).trim() : '';
  };
  const plan = between(
    /^2\. \*\*Plan chapters\.\*\*/m,
    /^3\. \*\*Build and publish the skeleton\.\*\*/m,
  );
  const voice = between(/^## How the story sounds/m, /^## Voice mode/m);
  if (!plan) {
    throw new Error('SKILL.md: no step 2 ("2. **Plan chapters.**" up to step 3) to send the model');
  }
  if (!voice) {
    throw new Error(
      'SKILL.md: no "## How the story sounds" section (up to "## Voice mode") to send the model',
    );
  }
  return `${plan}\n\n${voice}\n`;
}

/** What a recorded story says it was told under: a hash of the rules the model got, so a rules edit shows as stale. */
export const rulesHash = (skill: string): string =>
  createHash('sha256').update(storyRulesOf(skill)).digest('hex').slice(0, 16);

/*
 * `once-upon story build`: D/chapters.json -> D/file-map.json, the gate before a story is published, and the quality
 * findings the gate does not refuse. `check` is the findings alone. Publishing itself is the CLI's step between the two
 * halves of a build (publish lives above this package), so a build is `buildStory`, then the publish, then `buildFindings`.
 */
import path from 'node:path';
import { writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { finishedInOf } from '@once-upon-a-diff/terms/chapters';
import { gateCheck, gateRefusal, hunksNotCovered } from './gate.ts';
import { expandHunks } from './hunk-ids.ts';
import { thinHunks } from './hunk-coverage.ts';
import { findingsReport, findingsSummary, hasFails } from './story-report.ts';
import { storyFindings, type Finding } from './quality.ts';
import { lintTextRefs } from './text-refs.ts';
import { assignKeys, chapterProblems } from './validate.ts';
import { diffOf, load, ownersOf, readPlan, servedPlan } from './story-tool.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import type { Plan } from './chapters.ts';
import type { MapFile, StoryOpts, StoryRun } from './story-tool.ts';

/**
 * Where each file is told and finished, by the panel's own rules: a chapter tells a file by listing it, and finishes it
 * when it's the last chapter to list it or the newest "Since you read it" chapter that lists it (finishedInOf). Pointing
 * at a file's lines is a ref (`refs`), which needs the file listed: it moves nothing. A chapter an older story kept
 * as it was is read as it is on the panel.
 */
function buildMap(plan: Plan, diff: Map<string, DiffFile>, served?: Plan | null) {
  const rels = [...diff.keys()];
  const { chapters, kept, problems, uncovered } = gateCheck(plan, diff, served);
  const finishedIn = finishedInOf(chapters);
  const files: Record<string, MapFile> = {};
  for (const rel of rels) {
    files[rel] = { chapters: [], partial_in: [], finished_in: finishedIn[rel] ?? null };
  }
  chapters.forEach((chapter, i) => {
    for (const entry of chapter.files) {
      const file = files[entry.rel];
      if (file) {
        file.chapters.push(i + 1);
        if (entry.partial) {
          file.partial_in.push(i + 1);
        }
      }
    }
  });
  const thin = thinHunks(chapters, diff, { linked: true, kept });
  const perChapter = chapters.map((chapter, i) => {
    const step = i + 1;
    return {
      n: step,
      title: chapter.title,
      finishes: chapter.files
        .filter((entry) => files[entry.rel]?.finished_in === step)
        .map((entry) => entry.rel),
      partial: chapter.files
        .filter((entry) => entry.partial)
        .map((entry) => ({ rel: entry.rel, finished_in: files[entry.rel]?.finished_in ?? null })),
      revisits: chapter.files
        .filter(
          (entry) => !entry.partial && files[entry.rel] && files[entry.rel].finished_in !== step,
        )
        .map((entry) => entry.rel),
    };
  });
  return { files, chapters: perChapter, problems, uncovered, thin };
}

/** What `buildStory` leaves for the findings: the plan as written back, the diff and the plan the bridge serves. */
export interface Built {
  plan: Plan;
  diff: Map<string, DiffFile>;
  served: Plan | null;
}

type FileMap = ReturnType<typeof buildMap>;

const chaptersFileOf = (opts: StoryOpts) => opts.chapters || path.join(opts.dir, 'chapters.json');

/** Every chapter gets its key now, and keeps it: the bridge assigns what is missing, and it is written back here. */
function keyChapters(plan: Plan, chaptersFile: string, run: StoryRun) {
  const keyed = assignKeys(plan);
  if (keyed.length) {
    writeJsonAtomic(chaptersFile, plan);
    run.say(`Gave ${keyed.length} chapters a key: ${keyed.join(', ')}`);
  }
}

/** A chapter's `hunks` ids become refs on those hunks, written back (before the checks read refs). */
function expandChapterHunks(
  opts: StoryOpts,
  plan: Plan,
  diff: Map<string, DiffFile>,
  run: StoryRun,
) {
  const hunked = expandHunks(
    plan,
    diff,
    ownersOf(opts, diff, (line) => run.say(line)) || undefined,
  );
  if (hunked.problems.length) {
    throw new Error(`hunks:\n  - ${hunked.problems.join('\n  - ')}`);
  }
  run.extra.expanded = hunked.expanded;
  if (hunked.expanded) {
    writeJsonAtomic(chaptersFileOf(opts), plan);
    run.say(`Expanded ${hunked.expanded} hunk ids into refs`);
  }
}

function sayFileMap(map: FileMap, plan: Plan, diff: Map<string, DiffFile>, run: StoryRun) {
  const chapters = plan.chapters || [];
  const all = [...diff.values()];
  const placed =
    all.length - Object.values(map.files).filter((file) => !file.chapters.length).length;
  const partials = Object.values(map.files).filter((file) => file.partial_in.length).length;
  const hunks = all.reduce((sum, file) => sum + file.hunks.length, 0);
  run.extra.chapters = chapters.length;
  run.extra.hunks = hunks;
  const missed = map.uncovered.reduce((sum, file) => sum + file.hunks.length, 0);
  run.say(
    `Wrote file-map.json: ${chapters.length} chapters, ${all.length} files, ${placed} placed, ${partials} partial, ${hunks - missed} of ${hunks} hunks covered${map.thin.length ? `, ${map.thin.length} told thinly` : ''}`,
  );
  if (missed) {
    run.say(hunksNotCovered(map.uncovered));
  }
}

/**
 * The first half of a build: keys the chapters, expands hunk ids into refs, runs the gate and writes D/file-map.json, saying
 * each step on the run. It throws what the gate refuses.
 */
export async function buildStory(opts: StoryOpts, run: StoryRun): Promise<Built> {
  const { dir } = opts;
  const { pr, diff } = load(dir);
  const plan = readPlan(chaptersFileOf(opts));
  keyChapters(plan, chaptersFileOf(opts), run);
  expandChapterHunks(opts, plan, diff, run);
  const served = servedPlan(dir, pr);
  if (opts.noBridge) {
    // the bridge checks the plan itself when it publishes, against what it published before; this is the same check without that
    const refused = chapterProblems(plan, { diff, served });
    if (refused.length && !opts.allowMissing) {
      throw new Error(`chapters:\n  - ${refused.join('\n  - ')}`);
    }
  }
  for (const warning of lintTextRefs(plan)) {
    run.say(`warning: ${warning}`);
  }
  const map = buildMap(plan, diff, served);
  const refusal = gateRefusal(map, {
    allowMissing: !!opts.allowMissing,
    allowUncovered: !!opts.allowUncovered,
  });
  if (refusal) {
    throw new Error(refusal);
  }
  writeJsonAtomic(path.join(dir, 'file-map.json'), {
    pr: `${pr.repo}#${pr.number}`,
    mode: plan.mode || 'journey',
    files: map.files,
    chapters: map.chapters,
    ...(map.uncovered.length ? { uncovered_hunks: map.uncovered } : {}),
    ...(map.thin.length ? { thin_hunks: map.thin.length } : {}),
  });
  sayFileMap(map, plan, diff, run);
  return { plan, diff, served };
}

/** The quality rules the gate does not refuse, as a summary on stderr; the exit status is the gate's alone. */
export function buildFindings(built: Built, run: StoryRun): void {
  for (const line of findingsSummary(() =>
    countedFindings(storyFindings(built.plan, built.diff, built.served), run),
  )) {
    run.say(line);
  }
}

/** The findings, with their counts noted for the timings line. */
function countedFindings(findings: Finding[], run: StoryRun): Finding[] {
  const fails = findings.filter((finding) => finding.level === 'fail').length;
  run.extra.fails = fails;
  run.extra.warns = findings.length - fails;
  return findings;
}

/** The story's quality findings, one per line on stdout; fails the run when any is a `fail`, 0 for warnings or none. */
export async function checkStory(opts: StoryOpts, run: StoryRun): Promise<void> {
  const plan = readPlan(chaptersFileOf(opts));
  const served = servedPlan(opts.dir);
  const diff = diffOf(opts);
  const findings = countedFindings(
    storyFindings(
      plan,
      diff,
      served,
      ownersOf(opts, diff, (line) => run.say(line)),
    ),
    run,
  );
  const final = opts.final === true;
  run.print(`${findingsReport(findings, final).join('\n')}\n`);
  if (hasFails(findings, final)) {
    run.fail();
  }
}

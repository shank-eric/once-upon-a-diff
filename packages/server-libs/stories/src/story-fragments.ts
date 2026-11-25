/*
 * `once-upon story slice` and `merge`: the chapter writers' side of a fan-out. slice prints the packet one chapter's writer
 * reads; merge lays the fragments they wrote onto D/chapters.json (fragments.ts has the rules). Neither publishes.
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { mergeFragments, sliceOf, type Points } from './fragments.ts';
import { diffOf, readPlan } from './story-tool.ts';
import type { StoryOpts, StoryRun } from './story-tool.ts';

/** The packet one chapter's writer reads (fragments.ts sliceOf): `--chapter` is the chapter's key or its number. */
export async function sliceStory(opts: StoryOpts, run: StoryRun): Promise<void> {
  const { dir } = opts;
  const diff = diffOf(opts);
  const plan = readPlan(path.join(dir, 'chapters.json'));
  const points = readJson<Points>(path.join(dir, 'points.json'), {}) ?? {};
  const which = typeof opts.chapter === 'string' ? opts.chapter : '';
  const text = which ? sliceOf(plan, which, diff, points) : null;
  if (text === null) {
    throw new Error(
      `slice needs --chapter <key or number> naming a chapter of ${dir}/chapters.json`,
    );
  }
  run.print(`${text}\n`);
}

/**
 * Lays the chapter writers' fragments (D/fragments/*.json) onto D/chapters.json, filling only chapters with no text yet
 * (fragments.ts). The file is read and written in one synchronous step, so it is the one writer of chapters.json while
 * it runs. It prints a line per fragment and exits 1 when any was refused. Publishing is a separate step: `build`,
 * or `once-upon local --chapters` for a local story.
 */
export async function mergeStory(opts: StoryOpts, run: StoryRun): Promise<void> {
  const { dir } = opts;
  const fragmentDir = path.join(dir, 'fragments');
  if (opts.clear) {
    // a new telling starts with no fragments, so none from an earlier one fills (or orphans) its chapters
    const old = existsSync(fragmentDir)
      ? readdirSync(fragmentDir).filter((name) => name.endsWith('.json'))
      : [];
    old.forEach((name) => removeFile(path.join(fragmentDir, name)));
    run.say(`cleared ${old.length} fragments`);
    return;
  }
  const diff = diffOf(opts);
  const names = existsSync(fragmentDir)
    ? readdirSync(fragmentDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];
  const fragments = names.map((name) =>
    readJson<unknown>(path.join(fragmentDir, name), { __unreadable: name }),
  );
  const file = path.join(dir, 'chapters.json');
  const plan = readPlan(file);
  const { plan: merged, outcomes } = mergeFragments(plan, fragments, diff);
  if (outcomes.some((outcome) => outcome.status === 'merged')) {
    writeJsonAtomic(file, merged);
  }
  outcomes.forEach((outcome, i) => {
    const name = names[i] || '';
    run.say(
      `${outcome.status.padEnd(8)} ${name}${outcome.key ? ` (${outcome.key})` : ''}: ${outcome.why}`,
    );
  });
  const rejected = outcomes.filter((outcome) => outcome.status === 'rejected').length;
  const unwritten = (merged.chapters || []).filter(
    (chapter) => !String(chapter.narrative || '').trim() && !chapter.since,
  ).length;
  run.say(
    `${outcomes.filter((outcome) => outcome.status === 'merged').length} merged, ${rejected} refused, ${unwritten} chapters still without text`,
  );
  if (rejected) {
    run.fail();
  }
}

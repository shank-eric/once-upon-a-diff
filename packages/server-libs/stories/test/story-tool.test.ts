/*
 * The story verbs run in process, with a collecting run in place of stdout and stderr (the shim and the CLI command around
 * them are the bridge's story-commands.test.ts; fragments.test.ts, story-check.test.ts and the others run the whole helper).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { briefStory } from '../src/story-brief.ts';
import { buildFindings, buildStory, checkStory } from '../src/story-build.ts';
import { mergeStory, sliceStory } from '../src/story-fragments.ts';
import type { StoryOpts, StoryRun } from '../src/story-tool.ts';

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,2 +1,4 @@ fn',
  ' before',
  '+one',
  '+two',
  ' after',
  '',
].join('\n');

/** A run that keeps what a verb says, prints and fails with. */
function collect() {
  const seen = { said: [] as string[], printed: '', failed: false };
  const run: StoryRun = {
    say: (line) => seen.said.push(line),
    print: (text) => {
      seen.printed += text;
    },
    fail: () => {
      seen.failed = true;
    },
    extra: {},
  };
  return { run, seen };
}

/** A scratch folder as gather.sh and the planner leave it: pr.json, pr.diff and a chapters.json of one chapter. */
function scratch(chapters: unknown[] = [{ title: 'Chapter 1: A', files: ['src/a.js'], refs: [] }]) {
  const dir = tmp('story-tool');
  writeJson(path.join(dir, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/41',
    number: 41,
    title: 'Widgets',
    commits: [{ oid: 'a'.repeat(40), committedDate: 'x', messageHeadline: 'Add', messageBody: '' }],
  });
  writeFileSync(path.join(dir, 'pr.diff'), DIFF);
  writeJson(path.join(dir, 'chapters.json'), { mode: 'journey', chapters });
  return dir;
}
const opts = (dir: string, more: Partial<StoryOpts> = {}): StoryOpts => ({ dir, ...more });

test('brief prints the PR and its hunk ids, writes hunks.txt and counts the hunks', async () => {
  const dir = scratch();
  const { run, seen } = collect();
  await briefStory(opts(dir), run);
  const brief = JSON.parse(seen.printed);
  assert.equal(brief.pr.repo, 'acme/widgets');
  assert.deepEqual(brief.files[0].hunks, ['h1']);
  assert.match(readFileSync(path.join(dir, 'hunks.txt'), 'utf8'), /## h1 {2}R1-4/);
  assert.equal(run.extra.hunks, 1);
});

test("the brief's pr, commits and reviews blocks print the host's words as pr.json holds them", async () => {
  const dir = scratch();
  writeJson(path.join(dir, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/41',
    number: 41,
    title: 'Widgets',
    author: { login: 'ann' },
    baseRefName: 'main',
    headRefName: 'feature',
    baseRefOid: 'b'.repeat(40),
    headRefOid: 'a'.repeat(40),
    state: 'OPEN',
    isDraft: false,
    reviewDecision: 'CHANGES_REQUESTED',
    mergeStateStatus: 'HAS_HOOKS',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    mergedAt: null,
    body: 'Body',
    reviewRequests: [{ login: 'bo' }, { name: 'Cy' }, { slug: 'team' }],
    commits: [
      { oid: 'a'.repeat(40), committedDate: 'c1', messageHeadline: 'Add', messageBody: 'More' },
    ],
    reviews: [
      { author: { login: 'bo' }, state: 'DISMISSED', submittedAt: 'r1', body: 'No' },
      { author: null, state: 'APPROVED', submittedAt: 'r2', body: 'Yes' },
    ],
  });
  const { run, seen } = collect();
  await briefStory(opts(dir), run);
  const brief = JSON.parse(seen.printed);
  assert.deepEqual(brief.pr, {
    repo: 'acme/widgets',
    number: 41,
    title: 'Widgets',
    url: 'https://github.com/acme/widgets/pull/41',
    author: 'ann',
    base: 'main',
    head: 'feature',
    base_oid: 'b'.repeat(40),
    head_oid: 'a'.repeat(40),
    state: 'OPEN',
    draft: false,
    decision: 'CHANGES_REQUESTED',
    merge_state: 'HAS_HOOKS',
    created: '2026-01-01T00:00:00Z',
    updated: '2026-01-02T00:00:00Z',
    merged: null,
    body: 'Body',
    requested: ['bo', 'Cy', 'team'],
  });
  assert.deepEqual(brief.commits, [{ sha: 'a'.repeat(9), at: 'c1', subject: 'Add', body: 'More' }]);
  assert.deepEqual(brief.reviews, [
    { by: 'bo', state: 'DISMISSED', at: 'r1', body: 'No' },
    { state: 'APPROVED', at: 'r2', body: 'Yes' },
  ]);
});

test('brief with neither pr.json nor a range throws, and says what to pass', async () => {
  const { run } = collect();
  await assert.rejects(briefStory(opts(tmp('empty')), run), /no pr\.json in .*--repo <checkout>/);
});

test('build keys the chapters, writes file-map.json and says each step in order', async () => {
  const dir = scratch();
  const { run, seen } = collect();
  const built = await buildStory(opts(dir, { noBridge: true }), run);
  assert.match(seen.said[0], /^Gave 1 chapters a key: /);
  assert.match(
    seen.said[1],
    /^Wrote file-map\.json: 1 chapters, 1 files, 1 placed, 0 partial, 1 of 1 hunks covered/,
  );
  assert.equal(
    JSON.parse(readFileSync(path.join(dir, 'file-map.json'), 'utf8')).pr,
    'acme/widgets#41',
  );
  assert.equal(built.plan.chapters?.length, 1);
  assert.equal(run.extra.chapters, 1);
  assert.equal(seen.failed, false);
});

test('build refuses a file no chapter tells, and writes nothing', async () => {
  const dir = scratch([]);
  const { run } = collect();
  await assert.rejects(buildStory(opts(dir, { noBridge: true }), run), /src\/a\.js/);
  assert.equal(existsSync(path.join(dir, 'file-map.json')), false);
});

test('the findings summary is the second half of a build, and counts fails and warns', async () => {
  const dir = scratch();
  const { run, seen } = collect();
  const built = await buildStory(opts(dir, { noBridge: true }), run);
  const before = seen.said.length;
  buildFindings(built, run);
  assert.ok(seen.said.length > before, 'a summary line');
  assert.equal(typeof run.extra.fails, 'number');
  assert.equal(typeof run.extra.warns, 'number');
});

test('check prints the findings on stdout, and fails the run on a fail', async () => {
  const dir = scratch(); // no key yet: a fail
  const { run, seen } = collect();
  await checkStory(opts(dir), run);
  assert.match(seen.printed, /^fail plan story: chapter 1 has no key/);
  assert.equal(seen.failed, true);
  assert.deepEqual([run.extra.fails, run.extra.warns], [2, 2]);
  await buildStory(opts(dir, { noBridge: true }), collect().run); // keys the chapter
  const still = collect();
  await checkStory(opts(dir), still.run);
  assert.equal(
    still.seen.failed,
    false,
    'a chapter with no text is still being written, not failed',
  );
  const final = collect();
  await checkStory(opts(dir, { final: true }), final.run);
  assert.equal(final.seen.failed, true);
});

test('check with no chapters.json throws', async () => {
  const dir = scratch();
  const { run } = collect();
  await assert.rejects(checkStory(opts(dir, { chapters: path.join(dir, 'nope.json') }), run));
});

test('slice prints the chapter named by number, and throws for one that is not there', async () => {
  const dir = scratch();
  const { run, seen } = collect();
  await sliceStory(opts(dir, { chapter: '1' }), run);
  assert.match(seen.printed, /Chapter 1: A/);
  await assert.rejects(
    sliceStory(opts(dir, { chapter: '9' }), collect().run),
    /slice needs --chapter/,
  );
  await assert.rejects(sliceStory(opts(dir), collect().run), /slice needs --chapter/);
});

test("slice reads a published local story's local.diff, and names it when there is no diff at all", async () => {
  const dir = scratch();
  rmSync(path.join(dir, 'pr.diff'));
  await assert.rejects(
    sliceStory(opts(dir, { chapter: '1' }), collect().run),
    /local\.diff is missing/,
  );
  writeFileSync(path.join(dir, 'local.diff'), DIFF);
  const { run, seen } = collect();
  await sliceStory(opts(dir, { chapter: '1' }), run);
  assert.match(seen.printed, /Chapter 1: A/);
});

test('merge lays a fragment on a chapter with no text, says so, and --clear deletes the fragments', async () => {
  const dir = scratch();
  const keyed = collect();
  await buildStory(opts(dir, { noBridge: true }), keyed.run); // gives the chapter its key
  const plan = JSON.parse(readFileSync(path.join(dir, 'chapters.json'), 'utf8'));
  mkdirSync(path.join(dir, 'fragments'));
  writeJson(path.join(dir, 'fragments', 'one.json'), {
    key: plan.chapters[0].key,
    narrative: '### Chapter 1: A\n\nIt adds a line.',
    headline: 'Adds.',
  });
  const merged = collect();
  await mergeStory(opts(dir), merged.run);
  assert.match(merged.seen.said[0], /^merged +one\.json/);
  assert.match(
    merged.seen.said.at(-1) as string,
    /^1 merged, 0 refused, 0 chapters still without text$/,
  );
  assert.equal(merged.seen.failed, false);
  assert.match(
    JSON.parse(readFileSync(path.join(dir, 'chapters.json'), 'utf8')).chapters[0].narrative,
    /adds a line/,
  );

  const cleared = collect();
  await mergeStory(opts(dir, { clear: true }), cleared.run);
  assert.deepEqual(cleared.seen.said, ['cleared 1 fragments']);
  assert.equal(existsSync(path.join(dir, 'fragments', 'one.json')), false);
});

test('merge fails the run, without throwing, when a fragment is refused', async () => {
  const dir = scratch();
  mkdirSync(path.join(dir, 'fragments'));
  writeJson(path.join(dir, 'fragments', 'bad.json'), { key: 'no-such-chapter', narrative: 'x' });
  const { run, seen } = collect();
  await mergeStory(opts(dir), run);
  assert.equal(seen.failed, true);
  assert.match(seen.said[0], /^rejected +bad\.json/);
});

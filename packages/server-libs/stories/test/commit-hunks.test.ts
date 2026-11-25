import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '@once-upon-a-diff/test-kit/env';
import { git } from '@once-upon-a-diff/test-kit/git';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { commitDiffTexts, diffText } from '@once-upon-a-diff/adapters/git';
import { parseUnifiedDiff } from '../src/diff.ts';
import { hunkOwners, type HunkOwners } from '../src/commit-hunks.ts';
import { hunkIdsOf, expandHunks } from '../src/hunk-ids.ts';
import type { Plan, PlanChapter } from '../src/chapters.ts';
import { storyFindings, type Check, type Finding } from '../src/quality.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const lines = (count: number, edits: Record<number, string> = {}) =>
  Array.from({ length: count }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';

/** A repo with commits on a branch, files written as {rel: text}; null deletes. Returns the base, the head and the shas. */
function repoWith(base: Record<string, string>, steps: Record<string, string | null>[]) {
  const repo = tmp('commit-hunks');
  git(repo, 'init', '-q', '-b', 'feature');
  const write = (files: Record<string, string | null>) => {
    for (const [rel, text] of Object.entries(files)) {
      if (text === null) {
        git(repo, 'rm', '-q', rel);
        continue;
      }
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      writeFileSync(path.join(repo, rel), text);
    }
    git(repo, 'add', '-A');
  };
  write(base);
  git(repo, 'commit', '-q', '-m', 'base');
  const baseOid = git(repo, 'rev-parse', 'HEAD');
  steps.forEach((files, index) => {
    write(files);
    git(repo, 'commit', '-q', '-m', `commit ${index + 1}`);
  });
  return { repo, baseOid, headOid: git(repo, 'rev-parse', 'HEAD') };
}

function ownersOfRepo(repo: string, baseOid: string, headOid: string) {
  const diff = parseUnifiedDiff(diffText(repo, baseOid, headOid));
  const commits = (commitDiffTexts(repo, baseOid, headOid) ?? []).map((one) => ({
    sha: one.sha,
    diff: parseUnifiedDiff(one.text),
  }));
  return { diff, owners: hunkOwners(commits, diff) };
}

const idOf = (diff: ReturnType<typeof parseUnifiedDiff>, rel: string, index = 0) =>
  hunkIdsOf(diff).filter((entry) => entry.rel === rel)[index].id;
const summary = (owners: HunkOwners, id: string) =>
  (owners.get(id) || []).map((part) => `${part.commit}:${part.side}${part.start}-${part.end}`);

test('owners: each hunk goes to the commit that made it, through shifts, a rename and a deletion', () => {
  const { repo, baseOid, headOid } = repoWith({ 'a.ts': lines(40), 'b.ts': lines(20) }, [
    { 'a.ts': lines(40, { 5: 'one' }) },
    { 'a.ts': lines(40, { 5: 'one', 30: 'two' }), 'b.ts': null, 'c.ts': lines(20, { 3: 'moved' }) },
    {
      // commit 3: two lines on top (shifts both), line 20 gone, commit 2's line 30 rewritten
      'a.ts':
        'top 1\ntop 2\n' +
        lines(40, { 5: 'one', 30: 'three' })
          .split('\n')
          .filter((line) => line !== 'line 20')
          .join('\n'),
    },
  ]);
  const { diff, owners } = ownersOfRepo(repo, baseOid, headOid);
  const aHunks = hunkIdsOf(diff).filter((entry) => entry.rel === 'a.ts');
  const found = aHunks.map((entry) => summary(owners, entry.id));
  // the top two lines (commit 3) and line 5 (commit 1) share one hunk, as a split hunk; line 20's removal is commit 3's;
  // line 30 was rewritten by commit 3, so it is commit 3's, not commit 2's
  assert.equal(found.length, 3, JSON.stringify(found));
  assert.deepEqual(found[0], ['1:R7-7', '3:R1-2']);
  assert.deepEqual(found[1], ['3:L20-20']);
  assert.deepEqual(found[2], ['3:R31-31']);
  // the rename: c.ts is b.ts renamed by commit 2 with one edit
  assert.deepEqual(summary(owners, idOf(diff, 'c.ts')), ['2:R3-3']);
});

test('owners: a file changed by two commits is owned hunk by hunk', () => {
  const { repo, baseOid, headOid } = repoWith({ 'f.ts': lines(40) }, [
    { 'f.ts': lines(40, { 5: 'first' }) },
    { 'f.ts': lines(40, { 5: 'first', 30: 'second' }) },
  ]);
  const { diff, owners } = ownersOfRepo(repo, baseOid, headOid);
  assert.deepEqual(summary(owners, idOf(diff, 'f.ts', 0)), ['1:R5-5']);
  assert.deepEqual(summary(owners, idOf(diff, 'f.ts', 1)), ['2:R30-30']);
});

// the success check: a story whose two chapters are two commits of one file
function twoCommits() {
  const first = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 3, `first ${i}`]));
  const second = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [i + 60, `second ${i}`]));
  const world = repoWith({ 'f.ts': lines(120) }, [
    { 'f.ts': lines(120, first) },
    { 'f.ts': lines(120, { ...first, ...second }) },
  ]);
  const { diff, owners } = ownersOfRepo(world.repo, world.baseOid, world.headOid);
  const plan = JSON.parse(
    readFileSync(
      path.join(HERE, 'fixtures/commit-stories/two-commits-one-file/chapters.json'),
      'utf8',
    ),
  ) as Plan;
  return { diff, owners, plan };
}
const clone = (plan: Plan): Plan => JSON.parse(JSON.stringify(plan)) as Plan;
const fails = (findings: Finding[], check: Check) =>
  findings.filter((finding) => finding.level === 'fail' && finding.check === check);

test('story: chapters that tell their own commits have no fail, and an unchecked story warns', () => {
  const { diff, owners, plan } = twoCommits();
  const found = storyFindings(plan, diff, null, owners);
  assert.deepEqual(
    fails(found, 'hunks').concat(fails(found, 'hunk-commit'), fails(found, 'plan')),
    [],
  );
  const blind = storyFindings(plan, diff);
  assert.deepEqual(fails(blind, 'hunk-commit'), []);
  assert.ok(blind.some((finding) => /not checked by commit/.test(finding.message)));
});

test("story: a hunk told in the other commit's chapter fails hunk-commit", () => {
  const { diff, owners, plan } = twoCommits();
  const moved = clone(plan);
  (moved.chapters as PlanChapter[])[0].hunks = ['h2'];
  (moved.chapters as PlanChapter[])[0].narrative = 'Told [here](ref:h2).';
  const found = fails(storyFindings(moved, diff, null, owners), 'hunk-commit');
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].chapter, 1);
  assert.match(found[0].message, /made by commit 2, not commit 1/);
});

test("story: commit 2's hunk with no ref fails hunks, naming chapter 2", () => {
  const { diff, owners, plan } = twoCommits();
  const bare = clone(plan);
  (bare.chapters as PlanChapter[])[1].hunks = [];
  // the story still points at it from chapter 1 under the union rule
  (bare.chapters as PlanChapter[])[0].hunks = ['h1', 'h2'];
  const found = fails(storyFindings(bare, diff, null, owners), 'hunks');
  assert.ok(
    found.some(
      (finding) =>
        finding.chapter === 2 && /chapter 2: no ref on f\.ts:60-100/.test(finding.message),
    ),
    JSON.stringify(found),
  );
});

test('story: chapters with no commit are checked as before', () => {
  const { diff, owners, plan } = twoCommits();
  const plain = clone(plan);
  for (const chapter of plain.chapters as PlanChapter[]) {
    delete chapter.commit;
  }
  (plain.chapters as PlanChapter[])[0].hunks = ['h2'];
  (plain.chapters as PlanChapter[])[0].narrative = 'Told [here](ref:h2).';
  assert.deepEqual(fails(storyFindings(plain, diff, null, owners), 'hunk-commit'), []);
});

test("story: a small file told whole in commit 1's chapter, with commit 2's edit unlisted in chapter 2, fails", () => {
  const { repo, baseOid, headOid } = repoWith({ 's.ts': lines(30) }, [
    { 's.ts': lines(30, { 2: 'one' }) },
    { 's.ts': lines(30, { 2: 'one', 25: 'two' }) },
  ]);
  const { diff, owners } = ownersOfRepo(repo, baseOid, headOid);
  const plan: Plan = {
    title: 't',
    overview: 'o',
    refs: [],
    chapters: [
      { key: 'a', title: 'A', headline: 'a', commit: 1, files: ['s.ts'], narrative: 'First.' },
      { key: 'b', title: 'B', headline: 'b', commit: 2, files: [], narrative: 'Second, in prose.' },
    ],
  } as Plan;
  const found = storyFindings(plan, diff, null, owners);
  assert.ok(
    fails(found, 'hunk-commit').some((one) => one.chapter === 1),
    JSON.stringify(found),
  );
});

test('build: a hunk two commits made gets each chapter a ref narrowed to its commit', () => {
  const { repo, baseOid, headOid } = repoWith({ 's.ts': lines(30) }, [
    { 's.ts': lines(30, { 5: 'one' }) },
    { 's.ts': lines(30, { 5: 'one', 8: 'two' }) },
  ]);
  const { diff, owners } = ownersOfRepo(repo, baseOid, headOid);
  const plan = {
    title: 't',
    overview: 'o',
    refs: [],
    chapters: [
      {
        key: 'a',
        title: 'A',
        headline: 'a',
        commit: 1,
        files: ['s.ts'],
        hunks: ['h1'],
        narrative: 'First.',
      },
      {
        key: 'b',
        title: 'B',
        headline: 'b',
        commit: 2,
        files: ['s.ts'],
        hunks: ['h1'],
        narrative: 'Second.',
      },
    ],
  } as unknown as Plan;
  expandHunks(plan, diff, owners);
  const spans = (plan.chapters as PlanChapter[]).map((chapter) =>
    (chapter.refs || []).map((ref) => `${ref.start}-${ref.end}`),
  );
  assert.deepEqual(spans, [['5-5'], ['8-8']]);
});

test('owners: a range with a merge commit is refused', () => {
  const { repo, baseOid } = repoWith({ 's.ts': lines(10) }, [{ 's.ts': lines(10, { 2: 'one' }) }]);
  git(repo, 'checkout', '-q', '-b', 'side', baseOid);
  writeFileSync(path.join(repo, 'm.ts'), 'm\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'main moved');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
  assert.equal(commitDiffTexts(repo, baseOid, git(repo, 'rev-parse', 'HEAD')), null);
});

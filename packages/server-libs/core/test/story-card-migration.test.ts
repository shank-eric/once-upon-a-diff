// `doctor --fix` writes a local story's card only where exactly one card's story slot names it, journals it, lists the rest, and
// can be undone. A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import {
  journalFile,
  storiesToCard,
  undoStoryCards,
} from '../src/orchestration/bridge/story-card-migration.ts';
import { storiesCardCheck } from '../src/orchestration/bridge/doctor/story-checks.ts';

function storyIn(home: string, id: string, extra: object = {}): string {
  const dir = path.join(home, id);
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), {
    kind: 'local',
    repo_path: '/gone',
    repo: 'acme/widgets',
    base: 'main',
    head: 'HEAD',
    branch: 'feat/x',
    ...extra,
  });
  return path.join(dir, 'meta.json');
}
const cardOf = (file: string) => JSON.parse(readFileSync(file, 'utf8')).card;

function world() {
  const home = tmp('card-migrate');
  const store = new BacklogStore(home);
  const one = store.add({
    title: 'One',
    repo: 'acme/widgets',
    branch: 'feat/x',
    story: 'local-one',
  });
  const landed = store.add({
    title: 'L',
    repo: 'acme/widgets',
    branch: 'feat/y',
    story: 'local-twice',
  });
  const open = store.add({
    title: 'O',
    repo: 'acme/widgets',
    branch: 'feat/y',
    story: 'local-twice',
    source: 'agent',
  });
  const branchOnly = store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/z' });
  const files = {
    one: storyIn(home, 'local-one'),
    twice: storyIn(home, 'local-twice', { branch: 'feat/y' }),
    none: storyIn(home, 'local-none', { branch: 'feat/q' }),
    onBranch: storyIn(home, 'local-onbranch', { branch: 'feat/z' }),
    has: storyIn(home, 'local-has', { card: one.id }),
  };
  return { home, store, one, landed, open, branchOnly, files };
}

test('a dry run lists what it would write and writes nothing', () => {
  const { home, one, files } = world();
  const dry = storiesToCard(home);
  assert.deepEqual(dry.done, [{ id: 'local-one', card: one.id }]);
  assert.deepEqual(dry.listed.map((entry) => entry.id).sort(), [
    'local-none',
    'local-onbranch',
    'local-twice',
  ]);
  assert.equal(cardOf(files.one), undefined);
  assert.ok(!existsSync(journalFile(home)));
});

test('--fix writes only the story one card names, and says why it left the others', () => {
  const { home, one, branchOnly, files } = world();
  const { done, listed } = storiesToCard(home, { write: true });
  assert.deepEqual(done, [{ id: 'local-one', card: one.id }]);
  assert.equal(cardOf(files.one), one.id);
  for (const left of [files.twice, files.none, files.onBranch]) {
    assert.equal(cardOf(left), undefined, 'left alone');
  }
  const why = (id: string) => listed.find((entry) => entry.id === id)?.why;
  assert.match(why('local-twice') ?? '', /2 cards name it/);
  assert.match(why('local-none') ?? '', /no card's story slot names it$/);
  assert.match(
    why('local-onbranch') ?? '',
    new RegExp(`${branchOnly.id} is the one card on its branch`),
  );
  assert.equal(cardOf(files.has), one.id, 'a story that already had a card is skipped');
});

test('a second run writes nothing, and the undo restores the stories', () => {
  const { home, one, files } = world();
  storiesToCard(home, { write: true });
  const before = readFileSync(files.one, 'utf8');
  const journal = readFileSync(journalFile(home), 'utf8');
  const again = storiesToCard(home, { write: true });
  assert.deepEqual(again.done, []);
  assert.equal(readFileSync(files.one, 'utf8'), before);
  assert.equal(readFileSync(journalFile(home), 'utf8'), journal);

  const meta = JSON.parse(before);
  writeFileSync(
    files.has,
    JSON.stringify({ ...JSON.parse(readFileSync(files.has, 'utf8')), card: one.id }),
  );
  const undone = undoStoryCards(home);
  assert.deepEqual(undone, { undone: ['local-one'], kept: [] });
  assert.equal(cardOf(files.one), undefined);
  const { card: _card, ...original } = meta;
  assert.deepEqual(JSON.parse(readFileSync(files.one, 'utf8')), original);
  assert.equal(cardOf(files.has), one.id, 'a story the migration did not write keeps its card');
  assert.deepEqual(undoStoryCards(home), { undone: [], kept: [] });
});

test('an undo leaves a story whose card changed since', () => {
  const { home, files } = world();
  storiesToCard(home, { write: true });
  writeFileSync(
    files.one,
    JSON.stringify({ ...JSON.parse(readFileSync(files.one, 'utf8')), card: 'bl_other000001' }),
  );
  assert.deepEqual(undoStoryCards(home), { undone: [], kept: ['local-one'] });
  assert.equal(cardOf(files.one), 'bl_other000001');
});

test('doctor: a plain run only reports, --fix writes; a story and card that disagree are a WARN', () => {
  const { home, one, files } = world();
  const env = (fix: boolean) => ({ home, fix }) as never;
  const dry = storiesCardCheck(env(false)) as { level: string; name: string }[];
  assert.ok(
    dry.some((found) => found.name === 'Stories name their card' && found.level === 'INFO'),
  );
  assert.equal(cardOf(files.one), undefined);
  const fixed = storiesCardCheck(env(true)) as { level: string; name: string }[];
  assert.ok(
    fixed.some((found) => found.name === 'Stories name their card' && found.level === 'PASS'),
  );
  assert.equal(cardOf(files.one), one.id);
  writeFileSync(
    files.one,
    JSON.stringify({ ...JSON.parse(readFileSync(files.one, 'utf8')), card: 'bl_other000001' }),
  );
  const warned = storiesCardCheck(env(false)) as { level: string; name: string; detail: string }[];
  assert.ok(warned.some((found) => found.level === 'WARN' && /bl_other000001/.test(found.detail)));
});

const asTold = (file: string, built: string) =>
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), built_at: built }),
  );

test('the migration re-reads each meta before its write: a story that got a card meanwhile is skipped and reported, its told fields kept', () => {
  const { home, files } = world();
  const done = storiesToCard(home, {
    write: true,
    between: () =>
      writeFileSync(
        files.one,
        JSON.stringify({
          ...JSON.parse(readFileSync(files.one, 'utf8')),
          card: 'bl_other000001',
          head_oid: 'newer',
        }),
      ),
  });
  assert.deepEqual(done.done, []);
  assert.match(done.listed.find((one) => one.id === 'local-one')?.why ?? '', /got a card/);
  const meta = JSON.parse(readFileSync(files.one, 'utf8'));
  assert.equal(meta.card, 'bl_other000001');
  assert.equal(meta.head_oid, 'newer');
});

test('a skipped story leaves no journal row: an undo never takes a card the migration did not write', () => {
  const { home, files } = world();
  storiesToCard(home, {
    write: true,
    between: () =>
      writeFileSync(
        files.one,
        JSON.stringify({ ...JSON.parse(readFileSync(files.one, 'utf8')), card: 'bl_other000001' }),
      ),
  });
  const rows = existsSync(journalFile(home))
    ? JSON.parse(readFileSync(journalFile(home), 'utf8')).written
    : [];
  assert.deepEqual(
    rows.filter((row: { id: string }) => row.id === 'local-one'),
    [],
  );
  assert.deepEqual(undoStoryCards(home), { undone: [], kept: [] });
  assert.equal(cardOf(files.one), 'bl_other000001');
});

test('a write that finds the story changed keeps the newer fields, not the copy read up front', () => {
  const { home, one, files } = world();
  storiesToCard(home, {
    write: true,
    between: () => asTold(files.one, '2026-12-15T12:00:00.000Z'),
  });
  const meta = JSON.parse(readFileSync(files.one, 'utf8'));
  assert.equal(meta.card, one.id);
  assert.equal(meta.built_at, '2026-12-15T12:00:00.000Z');
});

test('the undo re-reads before its write and leaves a story told again since, even with the same card', () => {
  const { home, one, files } = world();
  asTold(files.one, '2026-12-01T00:00:00.000Z');
  storiesToCard(home, { write: true });
  asTold(files.one, '2026-12-10T00:00:00.000Z');
  assert.deepEqual(undoStoryCards(home), { undone: [], kept: ['local-one'] });
  assert.equal(cardOf(files.one), one.id, 'a telling since the migration keeps its card');

  const again = world();
  asTold(again.files.one, '2026-12-01T00:00:00.000Z');
  storiesToCard(again.home, { write: true });
  const undone = undoStoryCards(again.home, {
    between: () => asTold(again.files.one, '2026-12-11T00:00:00.000Z'),
  });
  assert.deepEqual(undone, { undone: [], kept: ['local-one'] });
});

test('a crash between the journal and the write, then a rerun: one journal row, one undo line', () => {
  const { home, one, files } = world();
  storiesToCard(home, { write: true });
  const { card: _card, ...meta } = JSON.parse(readFileSync(files.one, 'utf8'));
  writeFileSync(files.one, JSON.stringify(meta));
  storiesToCard(home, { write: true });
  const rows = JSON.parse(readFileSync(journalFile(home), 'utf8')).written;
  assert.equal(rows.filter((row: { id: string }) => row.id === 'local-one').length, 1);
  assert.deepEqual(undoStoryCards(home), { undone: ['local-one'], kept: [] });
  assert.equal(cardOf(files.one), undefined);
  assert.ok(one);
});

test('the one-card-on-its-branch hint compares the repo too', () => {
  const home = tmp('card-migrate-repo');
  const store = new BacklogStore(home);
  store.add({ title: 'Q', repo: 'acme/other', branch: 'fix/lint' });
  storyIn(home, 'local-r', { branch: 'fix/lint', repo: 'acme/widgets' });
  const { listed } = storiesToCard(home);
  assert.match(listed[0].why, /^no card's story slot names it$/);
  const mine = store.add({ title: 'R', repo: 'acme/widgets', branch: 'fix/lint' });
  assert.match(storiesToCard(home).listed[0].why, new RegExp(`${mine.id} is the one card`));
});

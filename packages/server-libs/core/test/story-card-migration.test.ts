// `doctor --fix` links an old local story to a card by the rule in story-card-rule.ts (the one card that names it, the one card on its
// branch, the storyteller run's card, the only named card with recorded work), journals it, lists the rest, and can be undone.
// A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import {
  journalFile,
  storiesToCard,
  storyCardLines,
  undoStoryCards,
} from '../src/orchestration/bridge/story-card-migration.ts';
import {
  readStoryFacts,
  storiesCardCheck,
} from '../src/orchestration/bridge/doctor/story-checks.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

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
  indexStory(home, id, dir);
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
  const branchToo = store.add({ title: 'B2', repo: 'acme/widgets', branch: 'feat/z' });
  const files = {
    one: storyIn(home, 'local-one'),
    twice: storyIn(home, 'local-twice', { branch: 'feat/y' }),
    none: storyIn(home, 'local-none', { branch: 'feat/q' }),
    onBranch: storyIn(home, 'local-onbranch', { branch: 'feat/z' }),
    has: storyIn(home, 'local-has', { card: one.id }),
  };
  return { home, store, one, landed, open, branchOnly, branchToo, files };
}

test('a dry run lists what it would write and writes nothing', () => {
  const { home, one, files } = world();
  const dry = storiesToCard(home);
  assert.deepEqual(dry.done, [{ id: 'local-one', card: one.id, step: 'named' }]);
  assert.deepEqual(dry.listed.map((entry) => entry.id).sort(), [
    'local-none',
    'local-onbranch',
    'local-twice',
  ]);
  assert.equal(cardOf(files.one), undefined);
  assert.ok(!existsSync(journalFile(home)));
});

test('--fix writes only the story one card names, and says why it left the others', () => {
  const { home, one, branchOnly, branchToo, files } = world();
  const { done, listed } = storiesToCard(home, { write: true });
  assert.deepEqual(done, [{ id: 'local-one', card: one.id, step: 'named' }]);
  assert.equal(cardOf(files.one), one.id);
  for (const left of [files.twice, files.none, files.onBranch]) {
    assert.equal(cardOf(left), undefined, 'left alone');
  }
  const why = (id: string) => listed.find((entry) => entry.id === id)?.why;
  assert.match(why('local-twice') ?? '', /2 cards name it/);
  assert.match(why('local-twice') ?? '', /0 of them have recorded work/);
  assert.match(why('local-none') ?? '', /no card's story slot names it$/);
  assert.match(
    why('local-onbranch') ?? '',
    new RegExp(`2 cards are on its branch: ${branchOnly.id}, ${branchToo.id}`),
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
  const env = (fix: boolean) => ({ home, fix, stories: () => readStoryFacts(home) }) as never;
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

// The rule's steps (story-card-rule.ts).
const SID = 'aaaaaaaa';

function cardsHome() {
  const home = tmp('card-rule');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const add = (branch: string, extra: object = {}) =>
    store.add({ title: 'c', repo: 'acme/widgets', branch, ...extra });
  const run = (name: string, card: string, kind: 'author' | 'storyteller', outcome?: string) => {
    registry.start({ name, sid: SID, kind, task: 't', card });
    if (outcome) {
      registry.finish(name, { sid: SID, outcome });
    }
  };
  const archive = (...ids: string[]) => {
    const rows = readFileSync(store.file, 'utf8').split('\n').filter(Boolean);
    const mine = (row: string) => ids.includes(JSON.parse(row).id);
    mkdirSync(path.join(home, 'archive'), { recursive: true });
    appendFileSync(
      path.join(home, 'archive', 'backlog-2026-10.jsonl'),
      `${rows.filter(mine).join('\n')}\n`,
    );
    writeFileSync(store.file, `${rows.filter((row) => !mine(row)).join('\n')}\n`);
  };
  const archiveRuns = (...names: string[]) => {
    const file = path.join(home, 'agents.jsonl');
    const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const mine = (row: string) => names.some((name) => JSON.parse(row).id.endsWith(`:${name}`));
    mkdirSync(path.join(home, 'archive'), { recursive: true });
    appendFileSync(
      path.join(home, 'archive', 'agents-2026-10.jsonl'),
      `${rows.filter(mine).join('\n')}\n`,
    );
    writeFileSync(file, `${rows.filter((row) => !mine(row)).join('\n')}\n`);
  };
  return { home, store, registry, add, run, archive, archiveRuns };
}

const dryOf = (home: string) => storiesToCard(home);
const whyOf = (home: string, id: string) =>
  storiesToCard(home).listed.find((one) => one.id === id)?.why;

test('step branch: no card names the story and its branch has one card, stored, done or archived, dropped or not', () => {
  const { home, store, add, archive } = cardsHome();
  const stored = add('feat/a');
  const done = add('feat/b');
  store.start(done.id, { branch: 'feat/b' });
  store.done(done.id, { sha: 'abc1234' });
  const dropped = add('feat/c');
  store.drop(dropped.id);
  const old = add('feat/d');
  archive(old.id);
  for (const [id, branch] of [
    ['local-a', 'feat/a'],
    ['local-b', 'feat/b'],
    ['local-c', 'feat/c'],
    ['local-d', 'feat/d'],
  ]) {
    storyIn(home, id, { branch });
  }
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-a', card: stored.id, step: 'branch' },
    { id: 'local-b', card: done.id, step: 'branch' },
    { id: 'local-c', card: dropped.id, step: 'branch' },
    { id: 'local-d', card: old.id, step: 'branch' },
  ]);
});

test('step branch: two cards on the branch, a stored and an archived one, link nothing and list them', () => {
  const { home, add, archive } = cardsHome();
  const first = add('feat/a');
  const second = add('feat/a');
  archive(first.id);
  storyIn(home, 'local-a', { branch: 'feat/a' });
  assert.deepEqual(dryOf(home).done, []);
  assert.match(
    whyOf(home, 'local-a') ?? '',
    new RegExp(`2 cards are on its branch: .*${first.id}`),
  );
  assert.ok(second);
});

const noRepoStory = (file: string, repoPath: string | undefined, branch: string) =>
  writeJson(file, {
    kind: 'local',
    ...(repoPath ? { repo_path: repoPath } : {}),
    base: 'main',
    head: 'HEAD',
    branch,
  });

test('step branch: the same branch name in two repos is the story’s repo alone; a story with no repo and a card in each lists', () => {
  const { home, store } = cardsHome();
  const mine = store.add({ title: 'm', repo: 'acme/widgets', branch: 'fix/lint' });
  store.add({ title: 'o', repo: 'other/widgets', branch: 'fix/lint' });
  storyIn(home, 'local-r', { branch: 'fix/lint', repo: 'acme/widgets' });
  noRepoStory(storyIn(home, 'local-n'), '/dev/widgets', 'fix/lint');
  assert.deepEqual(dryOf(home).done, [{ id: 'local-r', card: mine.id, step: 'branch' }]);
  assert.match(whyOf(home, 'local-n') ?? '', /2 cards are on its branch/);
});

test('step branch: a story with no repo matches the card whose repo name is the folder its repo_path names, else nothing', () => {
  const { home, store } = cardsHome();
  const widgets = store.add({ title: 'w', repo: 'acme/widgets', branch: 'fix/lint' });
  const noRepoCard = store.add({ title: 'n', branch: 'fix/other' });
  store.add({ title: 'o', repo: 'acme/other', branch: 'fix/lint' });
  noRepoStory(storyIn(home, 'local-w'), '/dev/widgets', 'fix/lint');
  noRepoStory(storyIn(home, 'local-t'), '/dev/widgets-worktrees/fix-lint', 'fix/lint');
  noRepoStory(storyIn(home, 'local-x'), '/dev/Configuration', 'fix/lint');
  noRepoStory(storyIn(home, 'local-nopath'), undefined, 'fix/lint');
  noRepoStory(storyIn(home, 'local-cardnorepo'), '/dev/anything', 'fix/other');
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-w', card: widgets.id, step: 'branch' },
    { id: 'local-t', card: widgets.id, step: 'branch' },
    { id: 'local-cardnorepo', card: noRepoCard.id, step: 'branch' },
  ]);
  assert.match(whyOf(home, 'local-x') ?? '', /^no card's story slot names it$/);
  assert.match(whyOf(home, 'local-nopath') ?? '', /2 cards are on its branch/);
});

test('step branch: a default branch is never matched, with a repo or without', () => {
  const { home, store } = cardsHome();
  store.add({ title: 'm', repo: 'acme/widgets', branch: 'master' });
  store.add({ title: 'd', repo: 'acme/widgets', branch: 'develop' });
  store.add({ title: 'a', repo: 'acme/widgets', branch: 'main' });
  storyIn(home, 'local-master', { branch: 'master' });
  storyIn(home, 'local-develop', { branch: 'develop' });
  noRepoStory(storyIn(home, 'local-main'), '/dev/widgets', 'main');
  assert.deepEqual(dryOf(home).done, []);
  assert.equal(dryOf(home).listed.length, 3);
});

test('step branch does not apply where a card names the story', () => {
  const { home, add } = cardsHome();
  add('feat/a');
  add('feat/a', { story: 'local-a' });
  add('feat/a', { story: 'local-a' });
  storyIn(home, 'local-a', { branch: 'feat/a' });
  assert.deepEqual(dryOf(home).done, []);
  assert.match(whyOf(home, 'local-a') ?? '', /^2 cards name it/);
});

test('step teller: the card of the storyteller run whose outcome is the story id, a finisher too', () => {
  const { home, add, run } = cardsHome();
  const [firstA, secondA, firstB, secondB] = [
    add('feat/a', { story: 'local-a' }),
    add('feat/a', { story: 'local-a' }),
    add('feat/b', { story: 'local-b' }),
    add('feat/b', { story: 'local-b' }),
  ];
  storyIn(home, 'local-a', { branch: 'feat/a' });
  storyIn(home, 'local-b', { branch: 'feat/b' });
  run('story-a', secondA.id, 'storyteller', 'local-a');
  run('finish-b', firstB.id, 'storyteller', 'story local-b');
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-a', card: secondA.id, step: 'teller' },
    { id: 'local-b', card: firstB.id, step: 'teller' },
  ]);
  assert.ok(firstA && secondB);
});

test('step teller: the id is a whole word (never the start of a longer story id), the run is a storyteller, the card is one that names it', () => {
  const { home, add, run, registry } = cardsHome();
  const firstA = add('feat/a', { story: 'local-a' });
  const secondA = add('feat/a', { story: 'local-a' });
  const other = add('feat/o');
  storyIn(home, 'local-a', { branch: 'feat/a' });
  run('story-secondA', firstA.id, 'storyteller', 'local-a-2');
  run('author-a', secondA.id, 'author', 'local-a');
  run('story-o', other.id, 'storyteller', 'local-a');
  assert.deepEqual(
    dryOf(home).done,
    [],
    'a longer id, an author, and a card that does not name it',
  );
  assert.match(whyOf(home, 'local-a') ?? '', /names .*, which does not name it/);
  assert.ok(registry);
});

test('step teller: an outcome recorded on a state event counts, though the finish replaced it', () => {
  const { home, add, registry } = cardsHome();
  const firstA = add('feat/a', { story: 'local-a' });
  add('feat/a', { story: 'local-a' });
  storyIn(home, 'local-a', { branch: 'feat/a' });
  registry.start({ name: 'story-a', sid: SID, kind: 'storyteller', task: 't', card: firstA.id });
  registry.state('story-a', { sid: SID, state: 'review', outcome: 'local-a' });
  registry.finish('story-a', { sid: SID, outcome: 'approved, merged' });
  assert.deepEqual(dryOf(home).done, [{ id: 'local-a', card: firstA.id, step: 'teller' }]);
});

test('step teller: two storyteller cards for one story is a tie, and the work step decides', () => {
  const { home, add, run } = cardsHome();
  const firstA = add('feat/a', { story: 'local-a' });
  const secondA = add('feat/a', { story: 'local-a' });
  storyIn(home, 'local-a', { branch: 'feat/a' });
  run('story-a', firstA.id, 'storyteller', 'local-a');
  run('story-a-2', secondA.id, 'storyteller', 'story local-a');
  assert.deepEqual(dryOf(home).done, [], 'both cards have a run: two with recorded work');
  assert.match(whyOf(home, 'local-a') ?? '', /storyteller outcomes that are its id name 2 cards/);
});

test('step work: the only named card with an attach, a run or a landing, and not dropped', () => {
  const { home, store, add, run } = cardsHome();
  const attached = [add('feat/a', { story: 'local-a' }), add('feat/a', { story: 'local-a' })];
  store.attach(attached[1].id, { repo: 'acme/widgets', branch: 'feat/a' });
  const ran = [add('feat/b', { story: 'local-b' }), add('feat/b', { story: 'local-b' })];
  run('author-b', ran[0].id, 'author');
  const landed = [add('feat/c', { story: 'local-c' }), add('feat/c', { story: 'local-c' })];
  store.start(landed[1].id, { branch: 'feat/c' });
  store.done(landed[1].id, { sha: 'abc1234' });
  for (const id of ['a', 'b', 'c']) {
    storyIn(home, `local-${id}`, { branch: `feat/${id}` });
  }
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-a', card: attached[1].id, step: 'work' },
    { id: 'local-b', card: ran[0].id, step: 'work' },
    { id: 'local-c', card: landed[1].id, step: 'work' },
  ]);
});

test('step work: a dropped card with work is passed over, an archived one counts, two with work is a tie, none lists', () => {
  const { home, store, add, run, archive } = cardsHome();
  const dropped = add('feat/a', { story: 'local-a' });
  const live = add('feat/a', { story: 'local-a' });
  run('author-a', dropped.id, 'author');
  store.drop(dropped.id);
  run('author-secondA', live.id, 'author');
  const old = add('feat/b', { story: 'local-b' });
  add('feat/b', { story: 'local-b' });
  store.attach(old.id, { repo: 'acme/widgets', branch: 'feat/b' });
  archive(old.id);
  const tie = [add('feat/c', { story: 'local-c' }), add('feat/c', { story: 'local-c' })];
  run('author-c1', tie[0].id, 'author');
  run('author-c2', tie[1].id, 'author');
  add('feat/d', { story: 'local-d' });
  add('feat/d', { story: 'local-d' });
  const onlyDropped = add('feat/e', { story: 'local-e' });
  add('feat/e', { story: 'local-e' });
  run('author-e', onlyDropped.id, 'author');
  store.drop(onlyDropped.id);
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    storyIn(home, `local-${id}`, { branch: `feat/${id}` });
  }
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-a', card: live.id, step: 'work' },
    { id: 'local-b', card: old.id, step: 'work' },
  ]);
  assert.match(whyOf(home, 'local-c') ?? '', /2 of them have recorded work and are not dropped/);
  assert.match(whyOf(home, 'local-d') ?? '', /0 of them have recorded work/);
  assert.match(whyOf(home, 'local-e') ?? '', /0 of them have recorded work/);
});

test('a dry run is what --fix does, step by step, and an undo takes back every step', () => {
  const { home, store, add, run } = cardsHome();
  const named = add('feat/n', { story: 'local-n' });
  const onBranch = add('feat/b');
  const [teller] = [add('feat/t', { story: 'local-t' }), add('feat/t', { story: 'local-t' })];
  const [, worked] = [add('feat/w', { story: 'local-w' }), add('feat/w', { story: 'local-w' })];
  store.attach(worked.id, { repo: 'acme/widgets', branch: 'feat/w' });
  run('story-t', teller.id, 'storyteller', 'local-t');
  const files = ['n', 'b', 't', 'w'].map((id) =>
    storyIn(home, `local-${id}`, { branch: `feat/${id}` }),
  );
  const before = files.map((file) => readFileSync(file, 'utf8'));
  const dry = dryOf(home);
  assert.deepEqual(dry.done.map((one) => [one.id, one.step]).sort(), [
    ['local-b', 'branch'],
    ['local-n', 'named'],
    ['local-t', 'teller'],
    ['local-w', 'work'],
  ]);
  assert.deepEqual(files.map(cardOf), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(storiesToCard(home, { write: true }), dry);
  assert.deepEqual(files.map(cardOf), [named.id, onBranch.id, teller.id, worked.id]);
  const rows = JSON.parse(readFileSync(journalFile(home), 'utf8')).written;
  assert.deepEqual(rows.map((row: { id: string }) => row.id).sort(), [
    'local-b',
    'local-n',
    'local-t',
    'local-w',
  ]);
  assert.deepEqual(storiesToCard(home, { write: true }).done, []);
  assert.deepEqual(undoStoryCards(home).undone.sort(), [
    'local-b',
    'local-n',
    'local-t',
    'local-w',
  ]);
  assert.deepEqual(
    files.map((file) => readFileSync(file, 'utf8')),
    before,
  );
});

test('doctor names how many stories each step links', () => {
  const { home, add } = cardsHome();
  add('feat/b');
  storyIn(home, 'local-b', { branch: 'feat/b' });
  const dry = storiesCardCheck({
    home,
    fix: false,
    stories: () => readStoryFacts(home),
  } as never) as { detail: string }[];
  assert.match(
    dry[0].detail,
    /1 local stories would record their card \(1 branch\); every link, each with its step: once-upon doctor --story-cards/,
  );
  const fixed = storiesCardCheck({
    home,
    fix: true,
    stories: () => readStoryFacts(home),
  } as never) as { detail: string; level: string }[];
  assert.match(fixed[0].detail, /1 local stories now record their card \(1 branch\)/);
  assert.deepEqual(
    fixed.filter((one) => one.level === 'WARN'),
    [],
    'the empty slot the branch step leaves is no disagreement',
  );
});

test('step named: a card with no recorded work is not linked when another card on its branch has the work', () => {
  const { home, add, run, store } = cardsHome();
  const keeper = add('feat/a', { story: 'local-a' });
  const later = add('feat/a');
  run('author-a', later.id, 'author');
  const quiet = add('feat/b', { story: 'local-b' });
  const worked = add('feat/c', { story: 'local-c' });
  run('author-c', worked.id, 'author');
  const droppedRival = add('feat/c');
  run('author-c2', droppedRival.id, 'author');
  store.drop(droppedRival.id);
  const otherRepo = store.add({ title: 'o', repo: 'acme/other', branch: 'feat/b' });
  run('author-o', otherRepo.id, 'author');
  for (const id of ['a', 'b', 'c']) {
    storyIn(home, `local-${id}`, { branch: `feat/${id}` });
  }
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-b', card: quiet.id, step: 'named' },
    { id: 'local-c', card: worked.id, step: 'named' },
  ]);
  const why = whyOf(home, 'local-a') ?? '';
  assert.ok(why.includes(keeper.id) && why.includes(later.id), why);
  assert.match(why, /no recorded work/);
});

test('step named: a dropped card is not linked when the storyteller runs that told the story sit on another card', () => {
  const { home, add, run, store } = cardsHome();
  const dropped = add('feat/a', { story: 'local-a' });
  store.drop(dropped.id);
  const handoff = add('feat/a2');
  run('story-a', handoff.id, 'storyteller', 'local-a');
  const droppedTold = add('feat/b', { story: 'local-b' });
  run('story-b', droppedTold.id, 'storyteller', 'local-b');
  store.drop(droppedTold.id);
  const droppedUntold = add('feat/c', { story: 'local-c' });
  store.drop(droppedUntold.id);
  const live = add('feat/d', { story: 'local-d' });
  run('story-d', add('feat/d2').id, 'storyteller', 'local-d');
  for (const id of ['a', 'b', 'c', 'd']) {
    storyIn(home, `local-${id}`, { branch: `feat/${id}` });
  }
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-b', card: droppedTold.id, step: 'named' },
    { id: 'local-c', card: droppedUntold.id, step: 'named' },
    { id: 'local-d', card: live.id, step: 'named' },
  ]);
  const why = whyOf(home, 'local-a') ?? '';
  assert.ok(why.includes(dropped.id) && why.includes(handoff.id), why);
  assert.match(why, /dropped/);
});

test('step teller: the outcome is the id, `story <id>` or `fanout <id>: ...`, and nothing that only mentions it', () => {
  const { home, add, run } = cardsHome();
  const outcomes: [string, string | null][] = [
    ['local-a', 'local-a'],
    ['local-b', 'story local-b'],
    ['local-c', 'fanout local-c: skeleton up, 7 chapters to write'],
    ['local-d', 'Built local-d: 4 chapters'],
    ['local-e', 'fanout local-e-2: skeleton up'],
    ['local-f', 'superseded by local-f'],
    ['local-g', 'ch2 (local-g) refs h1'],
  ];
  const first: Record<string, string> = {};
  for (const [id, outcome] of outcomes) {
    first[id] = add(`feat/${id}`, { story: id }).id;
    run(`author-${id}`, add(`feat/${id}`, { story: id }).id, 'author');
    storyIn(home, id, { branch: `feat/${id}` });
    run(`story-${id}`, first[id], 'storyteller', outcome ?? undefined);
  }
  assert.deepEqual(
    dryOf(home).done.map((one) => [one.id, one.step]),
    [
      ['local-a', 'teller'],
      ['local-b', 'teller'],
      ['local-c', 'teller'],
    ],
  );
});

test('step teller: a run name used again on another card does not give its old outcomes to the newer card', () => {
  const { home, add, run } = cardsHome();
  const [first, second] = [
    add('feat/a', { story: 'local-a' }),
    add('feat/a', { story: 'local-a' }),
  ];
  const third = add('feat/z');
  run('author-1', first.id, 'author');
  run('author-2', second.id, 'author');
  run('story-a', first.id, 'storyteller', 'local-a');
  run('story-a', third.id, 'storyteller');
  storyIn(home, 'local-a', { branch: 'feat/a' });
  assert.deepEqual(dryOf(home).done, [{ id: 'local-a', card: first.id, step: 'teller' }]);
});

test('archived runs count: a storyteller run and recorded work that were archived', () => {
  const { home, add, run, archiveRuns } = cardsHome();
  const [told] = [add('feat/a', { story: 'local-a' }), add('feat/a', { story: 'local-a' })];
  run('story-a', told.id, 'storyteller', 'local-a');
  const worked = add('feat/b', { story: 'local-b' });
  add('feat/b', { story: 'local-b' });
  run('author-b', worked.id, 'author');
  const [tieOld, tieNew] = [
    add('feat/c', { story: 'local-c' }),
    add('feat/c', { story: 'local-c' }),
  ];
  run('story-c1', tieOld.id, 'storyteller', 'local-c');
  run('story-c2', tieNew.id, 'storyteller', 'local-c');
  for (const id of ['a', 'b', 'c']) {
    storyIn(home, `local-${id}`, { branch: `feat/${id}` });
  }
  const live = dryOf(home).done;
  archiveRuns('story-a', 'author-b', 'story-c1');
  assert.deepEqual(
    dryOf(home).done.map((one) => one.id),
    live.map((one) => one.id).filter((id) => id !== 'local-c'),
  );
  assert.deepEqual(dryOf(home).done, [
    { id: 'local-a', card: told.id, step: 'teller' },
    { id: 'local-b', card: worked.id, step: 'work' },
  ]);
  assert.match(whyOf(home, 'local-c') ?? '', /storyteller outcomes that are its id name 2 cards/);
});

test('doctor: a card that also names the story is no disagreement; one that does not is, and a story with no card or a closed one is not', () => {
  const { home, add } = cardsHome();
  const keeper = add('feat/a', { story: 'local-a' });
  add('feat/a', { story: 'local-a' });
  const wrong = add('feat/b', { story: 'local-b' });
  const other = add('feat/b');
  storyIn(home, 'local-a', { card: keeper.id });
  storyIn(home, 'local-b', { card: other.id });
  storyIn(home, 'local-c');
  const warn = (
    storiesCardCheck({ home, fix: false, stories: () => readStoryFacts(home) } as never) as {
      level: string;
      name: string;
      detail: string;
    }[]
  ).filter((one) => one.name === 'Story and card disagree');
  assert.equal(warn.length, 1);
  assert.equal(warn[0]!.level, 'WARN');
  assert.match(warn[0]!.detail, new RegExp(`${wrong.id}'s story local-b names ${other.id}`));
  assert.doesNotMatch(warn[0]!.detail, /local-a|local-c/);
});

test('doctor: a local story whose card holds another story in its slot is a WARN', () => {
  const { home, add } = cardsHome();
  const card = add('feat/a', { story: 'local-slot' });
  storyIn(home, 'local-slot');
  storyIn(home, 'local-told', { card: card.id });
  const out = storiesCardCheck({
    home,
    fix: false,
    stories: () => readStoryFacts(home),
  } as never) as { name: string; detail: string }[];
  const found = out.find((one) => one.name === 'Story and card disagree');
  assert.match(found?.detail ?? '', /local-told.*whose story is local-slot/);
  assert.doesNotMatch(found?.detail ?? '', /local-slot names/);
});

test('storyCardLines prints every link with its step and every story left alone with why, and writes nothing', () => {
  const { home, add } = cardsHome();
  const named = add('feat/a', { story: 'local-a' });
  const file = storyIn(home, 'local-a', { branch: 'feat/a' });
  storyIn(home, 'local-q', { branch: 'feat/q' });
  assert.deepEqual(storyCardLines(storiesToCard(home)), [
    `link   local-a -> ${named.id} (named: its one card names it)`,
    "alone  local-q (no card's story slot names it)",
  ]);
  assert.equal(cardOf(file), undefined);
  assert.ok(!existsSync(journalFile(home)));
});

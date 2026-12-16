// `once-upon local` records the story's card: --card, the --agent run's card by session, the open card the story names, the branch's one open card, a new
// card on a feature branch only; a fan-out skeleton (no --agent) and its finisher (with --agent) name one card.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { registerRuns, runVerb } from './helpers.ts';

function world(branch = 'feat/x') {
  const home = tmp('local-card-home');
  const repo = tmp('local-card-repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '-c', branch);
  writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'work');
  const store = new BacklogStore(home);
  const tell = (id: string, ...more: string[]) =>
    runVerb(
      home,
      [
        'local',
        '--repo',
        repo,
        '--base',
        base,
        '--head',
        branch,
        '--id',
        id,
        '--no-serve',
        '--no-open',
        ...more,
      ],
      { CLAUDE_CODE_SESSION_ID: 'aaaa1111-full-session' },
    );
  const metaOf = (id: string) => JSON.parse(readFileSync(path.join(home, id, 'meta.json'), 'utf8'));
  const slot = (card: string) => store.items().find((item) => item.id === card)?.story;
  return { home, store, tell, metaOf, slot };
}

test('--card records the card and moves its slot', async () => {
  const { store, tell, metaOf, slot } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  const other = store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  const told = await tell('local-a', '--card', other.id);
  assert.equal(told.code, 0, told.stderr);
  assert.equal(
    metaOf('local-a').card,
    other.id,
    'the flag beats the branch (two cards are open on it)',
  );
  assert.equal(slot(other.id), 'local-a');
  assert.equal(slot(card.id), null);
});

test('--agent gives the card of the run in this session', async () => {
  const { home, store, tell, metaOf, slot } = world();
  const mine = store.add({ title: 'Mine', repo: 'acme/widgets', branch: 'feat/x' });
  store.add({ title: 'Also', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  registerRuns(home, {
    sid: 'aaaa1111',
    name: 'tell-x',
    kind: 'storyteller',
    card: mine.id,
    started: '2026-12-01T10:00:00Z',
    now: { state: 'waiting', at: '2026-12-01T10:05:00Z' },
  });
  const told = await tell('local-b', '--agent', 'tell-x');
  assert.equal(told.code, 0, told.stderr);
  assert.equal(metaOf('local-b').card, mine.id);
  assert.equal(slot(mine.id), 'local-b');
});

test('a fan-out skeleton (--card, no --agent) and its finisher (--agent, no --card) name one card', async () => {
  const { home, store, tell, metaOf } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  const skeleton = await tell('local-fan', '--card', card.id);
  assert.equal(skeleton.code, 0, skeleton.stderr);
  registerRuns(home, {
    sid: 'aaaa1111',
    name: 'finish-x',
    kind: 'storyteller',
    card: card.id,
    started: '2026-12-01T10:00:00Z',
    now: { state: 'waiting', at: '2026-12-01T10:05:00Z' },
  });
  const finished = await tell('local-fan', '--agent', 'finish-x');
  assert.equal(finished.code, 0, finished.stderr);
  assert.equal(metaOf('local-fan').card, card.id);
  assert.equal(finished.stderr.includes('already names'), false);
});

test('no flag or agent: the one open card on the branch; with two the story goes to the one with an empty slot, and warns', async () => {
  const { store, tell, metaOf, slot } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets', branch: 'feat/x' });
  assert.equal((await tell('local-c')).code, 0);
  assert.equal(metaOf('local-c').card, card.id);
  assert.equal(slot(card.id), 'local-c');
  const second = store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  const told = await tell('local-d');
  assert.equal(metaOf('local-d').card, second.id);
  assert.match(told.stderr, new RegExp(`the story went to ${second.id} \\(pass --card`));
});

test('no card on a feature branch makes one; on a branch that is not a feature branch none', async () => {
  const feature = world();
  assert.equal((await feature.tell('local-e')).code, 0);
  const card = feature.store.items().find((item) => item.story === 'local-e');
  assert.ok(card);
  assert.equal(card.source, 'story');
  assert.equal(feature.metaOf('local-e').card, card.id);

  const trunk = world('develop');
  const before = trunk.store.items().length;
  assert.equal((await trunk.tell('local-f')).code, 0);
  assert.equal(trunk.metaOf('local-f').card, undefined);
  assert.equal(trunk.store.items().length, before);
});

test('a retold story with no flag keeps the open card its meta names: no new card, no warning', async () => {
  const { store, tell, metaOf, slot } = world();
  const card = store.add({ title: 'A', repo: 'acme/widgets' });
  assert.equal((await tell('local-r', '--card', card.id)).code, 0);
  const before = store.items().length;
  const again = await tell('local-r');
  assert.equal(again.code, 0, again.stderr);
  assert.equal(store.items().length, before, 'no stray card on the branch');
  assert.equal(metaOf('local-r').card, card.id);
  assert.equal(slot(card.id), 'local-r');
  assert.equal(again.stderr.includes('already names'), false);

  store.add({ title: 'B', repo: 'acme/widgets', branch: 'feat/x', source: 'agent' });
  store.add({ title: 'C', repo: 'acme/widgets', branch: 'feat/x', source: 'story' });
  const crowded = await tell('local-r');
  assert.equal(
    crowded.stderr.includes('pass --card'),
    false,
    'two open cards on the branch do not matter',
  );
});

test('a bad --card is refused before anything is published', async () => {
  const { home, store, tell } = world();
  const kept = store.add({ title: 'Old', repo: 'acme/widgets' });
  const rows = readFileSync(store.file, 'utf8').split('\n').filter(Boolean);
  mkdirSync(path.join(home, 'archive'), { recursive: true });
  writeFileSync(path.join(home, 'archive', 'backlog-2026-01.jsonl'), `${rows.join('\n')}\n`);
  writeFileSync(store.file, '');
  for (const [flag, say] of [
    [['--card', 'bl_nope0000001'], /no card bl_nope0000001/],
    [['--card'], /--card needs a card id/],
    [['--card', kept.id], /archived/],
  ] as const) {
    const told = await tell('local-bad', ...flag);
    assert.equal(told.code, 1);
    assert.match(told.stderr, say);
    assert.ok(!existsSync(path.join(home, 'local-bad')), 'nothing published');
  }
  assert.equal(store.items().length, 0, 'no card made');
});

test('a malformed card in the old meta does not survive a retell', async () => {
  const { home, tell, metaOf } = world('develop');
  assert.equal((await tell('local-m')).code, 0);
  const file = path.join(home, 'local-m', 'meta.json');
  writeFileSync(file, JSON.stringify({ ...metaOf('local-m'), card: 'bad card/x' }));
  assert.equal((await tell('local-m')).code, 0);
  assert.equal(metaOf('local-m').card, undefined);
});

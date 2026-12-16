// `once-upon publish` and `once-upon story publish` record --card on the PR story they publish, and refuse a card that is not stored as
// `local` does. A temp home, no process spawned.
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runVerb } from './helpers.ts';

const STORY = 'acme-widgets-7';

function world() {
  const home = tmp('publish-card-home');
  const dir = tmp('publish-card-dir');
  writeJson(path.join(dir, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/7',
    number: 7,
    title: 'Widgets',
    repo: 'acme/widgets',
  });
  writeJson(path.join(dir, 'chapters.json'), { chapters: [] });
  const store = new BacklogStore(home);
  return { home, dir, store, card: store.add({ title: 'A', repo: 'acme/widgets' }) };
}

const metaOf = (home: string) =>
  JSON.parse(readFileSync(path.join(home, STORY, 'meta.json'), 'utf8'));

for (const verb of [['publish'], ['story', 'publish']]) {
  test(`${verb.join(' ')} --card records the card on the PR story`, async () => {
    const { home, dir, card } = world();
    const done = await runVerb(home, [...verb, '--dir', dir, '--card', card.id]);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(metaOf(home).card, card.id);
  });

  test(`${verb.join(' ')} refuses a --card that is not stored, and publishes nothing`, async () => {
    const { home, dir, store } = world();
    const before = store.items().length;
    const done = await runVerb(home, [...verb, '--dir', dir, '--card', 'bl_nope0000001']);
    assert.notEqual(done.code, 0);
    assert.match(done.stderr + done.stdout, /no card bl_nope0000001/);
    assert.ok(!existsSync(path.join(home, STORY)), 'nothing published');
    assert.equal(store.items().length, before, 'no card made');
  });

  test(`${verb.join(' ')} refuses a --card that has landed, and publishes nothing`, async () => {
    const { home, dir, store, card } = world();
    store.done(card.id, { sha: 'abc1234', by: 'test' });
    const done = await runVerb(home, [...verb, '--dir', dir, '--card', card.id]);
    assert.notEqual(done.code, 0);
    assert.match(done.stderr + done.stdout, /has landed/);
    assert.ok(!existsSync(path.join(home, STORY)), 'nothing published');
  });

  test(`${verb.join(' ')} refuses a --card with no value, and publishes nothing`, async () => {
    const { home, dir } = world();
    const done = await runVerb(home, [...verb, '--dir', dir, '--card']);
    assert.notEqual(done.code, 0);
    assert.match(done.stderr + done.stdout, /--card needs a card id/);
    assert.ok(!existsSync(path.join(home, STORY)), 'nothing published');
  });
}

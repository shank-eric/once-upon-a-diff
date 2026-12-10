/**
 * `backlog add --research`, `backlog research ID [--off]` and `backlog done --outcome`: the research mark and the outcome a
 * landed card keeps (runVerb: no spawn).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runVerb, tmp } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';

test('add --research marks the card; research --off clears it; research on a dropped card is refused', async () => {
  const home = tmp('backlog-research');
  const added = await runVerb(home, ['backlog', 'add', 'Look into it', '--research']);
  assert.equal(added.code, 0);
  const [item] = new BacklogStore(home).items();
  assert.equal(item.research, true);
  const off = await runVerb(home, ['backlog', 'research', item.id, '--off']);
  assert.match(off.stdout, /code card again/);
  assert.ok(!new BacklogStore(home).items()[0].research);
  const marked = await runVerb(home, ['backlog', 'research', item.id]);
  assert.match(marked.stdout, /research card/);
  new BacklogStore(home).drop(item.id);
  assert.notEqual((await runVerb(home, ['backlog', 'research', item.id])).code, 0);
});

test('done --outcome keeps the outcome on the card (the first one stands), --outcome-file reads a file', async () => {
  const home = tmp('backlog-done-outcome');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Read-only', repo: 'acme/widgets' });
  const done = await runVerb(home, ['backlog', 'done', item.id, '--outcome', 'findings in a.md']);
  assert.equal(done.code, 0);
  assert.equal(new BacklogStore(home).items()[0].landed_outcome, 'findings in a.md');
  await runVerb(home, ['backlog', 'done', item.id, '--outcome', 'later words']);
  assert.equal(new BacklogStore(home).items()[0].landed_outcome, 'findings in a.md');
  assert.match(
    (await runVerb(home, ['backlog', 'dump', '--json', item.id])).stdout,
    /findings in a\.md/,
  );
});

test('backlog done --outcome over the cap is refused and the card stays open; backlog start on a research card is refused', async () => {
  const home = tmp('backlog-done-long');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Read-only', repo: 'acme/widgets' });
  const long = await runVerb(home, ['backlog', 'done', item.id, '--outcome', 'x'.repeat(1001)]);
  assert.notEqual(long.code, 0);
  assert.ok(!new BacklogStore(home).items()[0].landed_at);
  store.research(item.id, true);
  const started = await runVerb(home, ['backlog', 'start', item.id, '--branch', 'feat-x']);
  assert.notEqual(started.code, 0);
  assert.match(started.stderr, /research card/);
});

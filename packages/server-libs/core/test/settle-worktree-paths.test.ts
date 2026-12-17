/*
 * `card settle`'s worktree rule (src/features/cards/settle-paths.ts): on open cards it clears a stored worktree path that git does not list
 * and the disk does not have, or that is the repo's main checkout, and leaves every other case alone. Git is a real temp repo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { SettleDeps } from '../src/features/cards/settle-sweep.ts';
import {
  planWorktreePaths,
  worktreePathLines,
  writeWorktreePaths,
} from '../src/features/cards/settle-paths.ts';

const REPO = 'acme/widgets';

function world() {
  const home = tmp('settle-paths-home');
  const fixture = worktreeFixture();
  const store = new BacklogStore(home);
  const runs: LedgerAgent[] = [];
  const deps: Pick<SettleDeps, 'agents' | 'checkoutOf' | 'checkoutsOf' | 'listWorktrees'> = {
    agents: () => runs,
    checkoutOf: () => fixture.main,
  };
  const card = (title: string, worktree: string | null, more: Record<string, unknown> = {}) => {
    const item = store.add({ title, source: 'agent', repo: REPO, ...more });
    return worktree ? store.link(item.id, { worktree }).id : item.id;
  };
  const verdicts = async (overrides: Partial<typeof deps> = {}) =>
    Object.fromEntries(
      (await planWorktreePaths(home, { ...deps, ...overrides })).map((row) => [
        row.item.id,
        row.kind,
      ]),
    );
  return { home, fixture, store, runs, deps, card, verdicts };
}

test('a gone path and a main checkout are cleared; a listed, an unlisted and an unreadable one are left', async () => {
  const { fixture, card, verdicts } = world();
  const linked = fixture.add('feat/live');
  const unlisted = path.join(fixture.trees, 'not-git');
  mkdirSync(unlisted);
  const ids = {
    gone: card('gone', path.join(fixture.trees, 'gone')),
    main: card('main', fixture.main),
    listed: card('listed', linked),
    unlisted: card('unlisted', unlisted),
    none: card('none', null),
  };
  assert.deepEqual(await verdicts(), {
    [ids.gone]: 'clear',
    [ids.main]: 'clear',
    [ids.listed]: 'keep',
    [ids.unlisted]: 'report',
  });
});

test('a repo with no known checkout, a failed list and a timed-out list leave the path alone', async () => {
  const { fixture, card, verdicts } = world();
  const id = card('gone', path.join(fixture.trees, 'gone'));
  assert.deepEqual(await verdicts({ checkoutOf: () => null }), { [id]: 'keep' });
  assert.deepEqual(await verdicts({ listWorktrees: () => null }), { [id]: 'keep' });
  assert.deepEqual(await verdicts(), { [id]: 'clear' });
});

test('a path git lists but the disk lost stays (git has it); a landed or dropped card is not touched', async () => {
  const { fixture, store, card, verdicts } = world();
  const lost = fixture.add('feat/lost');
  const lostId = card('lost', lost);
  rmSync(lost, { recursive: true });
  const gone = path.join(fixture.trees, 'gone');
  const landed = card('landed', gone);
  store.start(landed, { branch: 'feat/landed', repo: REPO });
  store.done(landed, { sha: 'a'.repeat(40) });
  const dropped = card('dropped', gone);
  store.drop(dropped, 'test');
  assert.deepEqual(await verdicts(), { [lostId]: 'keep' });
});

test('a run at work, at a plan, fixing or at a question keeps the path; one parked on a story review does not', async () => {
  const { fixture, runs, card, verdicts } = world();
  const id = card('gone', path.join(fixture.trees, 'gone'));
  for (const state of ['running', 'plan', 'fixing', 'waiting']) {
    runs.splice(0, runs.length, { sid: 'abcd1234', name: 'run', state, card: id } as LedgerAgent);
    assert.deepEqual(await verdicts(), { [id]: 'keep' }, state);
  }
  runs.splice(0, runs.length, {
    sid: 'abcd1234',
    name: 'run',
    state: 'waiting',
    review: true,
    card: id,
  } as LedgerAgent);
  assert.deepEqual(await verdicts(), { [id]: 'clear' });
});

test('every known checkout of a repo is read: a worktree of the second one is listed, its main checkout is main', async () => {
  const { fixture, card, verdicts } = world();
  const other = worktreeFixture();
  const listed = card('listed', other.add('feat/second'));
  const main = card('main', other.main);
  const checkoutsOf = () => [fixture.main, other.main];
  assert.deepEqual(await verdicts({ checkoutsOf }), { [listed]: 'keep', [main]: 'clear' });
});

test('a stored path is matched to the spelling git uses, through a symlinked parent', async () => {
  const { fixture, card, verdicts } = world();
  const live = fixture.add('feat/live');
  const alias = path.join(tmp('alias'), 'base');
  symlinkSync(fixture.base, alias);
  const spelled = (dir: string) => path.join(alias, path.relative(fixture.base, dir));
  const listed = card('listed', spelled(live));
  const gone = card('gone', spelled(path.join(fixture.trees, 'gone')));
  const main = card('main', spelled(fixture.main));
  assert.deepEqual(await verdicts(), { [listed]: 'keep', [gone]: 'clear', [main]: 'clear' });
});

test('a main checkout is main whichever half says so: the first git entry, or git dir equal to the common one', async () => {
  const { fixture, card, verdicts } = world();
  const clone = worktreeFixture();
  const firstEntry = card('first', path.join(fixture.trees, 'vanished'));
  const cloneMain = card('clone', clone.main);
  const listing = () => [{ path: path.join(fixture.trees, 'vanished'), branch: 'main' }];
  assert.deepEqual(await verdicts({ listWorktrees: listing as never }), {
    [firstEntry]: 'clear',
    [cloneMain]: 'clear',
  });
});

test('a repo recorded by one of its linked worktrees: that worktree stays, the main checkout clears', async () => {
  const { fixture, card, verdicts } = world();
  const linked = fixture.add('feat/restart');
  const kept = card('linked', linked);
  const main = card('main', fixture.main);
  assert.deepEqual(await verdicts({ checkoutOf: () => linked }), {
    [kept]: 'keep',
    [main]: 'clear',
  });
});

test('the lines name each card by rule and reason, and a dry run writes nothing', async () => {
  const { home, fixture, store, card, deps } = world();
  const gone = path.join(fixture.trees, 'gone');
  const id = card('gone', gone);
  const before = readFileSync(store.file, 'utf8');
  const rows = await planWorktreePaths(home, deps);
  const text = worktreePathLines(rows).join('\n');
  assert.match(text, /would clear 1 stored worktree path/);
  assert.match(text, /^kept: none$/m);
  assert.ok(text.includes(`worktree  ${id}  agent  `));
  assert.ok(text.includes(gone));
  assert.ok(!text.includes('gone  agent  gone'), 'the title is not printed');
  assert.equal(readFileSync(store.file, 'utf8'), before);
});

test('--write clears the path with an unlink and changes nothing else; a second pass finds nothing', async () => {
  const { home, fixture, store, card, deps } = world();
  const gone = path.join(fixture.trees, 'gone');
  const id = card('gone', gone, { branch: 'feat/gone' });
  const main = card('main', fixture.main);
  const keepOnDisk = fixture.add('feat/live');
  const kept = card('kept', keepOnDisk);
  const before = store.items().find((one) => one.id === id)!;
  const done = writeWorktreePaths(home, await planWorktreePaths(home, deps), deps);
  assert.deepEqual(done, { cleared: 2, skipped: 0 });
  const after = store.items().find((one) => one.id === id)!;
  assert.equal(after.worktree, null);
  assert.deepEqual({ ...after, worktree: null }, { ...before, worktree: null });
  assert.equal(store.items().find((one) => one.id === main)!.worktree, null);
  assert.equal(store.items().find((one) => one.id === kept)!.worktree, keepOnDisk);
  assert.ok(existsSync(fixture.main) && existsSync(keepOnDisk), 'no folder was touched');
  assert.ok(readFileSync(store.file, 'utf8').includes('"by":"settle:worktree"'));
  assert.deepEqual(await planWorktreePaths(home, deps), [
    { item: store.items().find((one) => one.id === kept)!, kind: 'keep', why: 'git lists it' },
  ]);
});

test('the kept line counts the kept cards by reason', async () => {
  const { home, fixture, runs, card, deps } = world();
  card('listed', fixture.add('feat/live'));
  card('listed too', fixture.add('feat/live2'));
  const busy = card('busy', path.join(fixture.trees, 'gone'));
  runs.push({ sid: 'abcd1234', name: 'run', state: 'running', card: busy } as LedgerAgent);
  const text = worktreePathLines(await planWorktreePaths(home, deps)).join('\n');
  assert.match(text, /^kept: 2 git lists it; 1 a run is open/m);
  const failing = worktreePathLines(
    await planWorktreePaths(home, { ...deps, listWorktrees: () => null }),
  ).join('\n');
  assert.match(failing, /^kept: 2 git could not list the worktrees of its repo; 1 a run is open/m);
});

test('a run of any open kind that opened on a card since the read makes the write skip it', async () => {
  for (const state of ['running', 'plan', 'fixing', 'waiting']) {
    const { home, fixture, runs, card, deps } = world();
    card('gone', path.join(fixture.trees, 'gone'));
    const rows = await planWorktreePaths(home, deps);
    runs.push({ sid: 'abcd1234', name: 'run', state, card: rows[0].item.id } as LedgerAgent);
    assert.deepEqual(writeWorktreePaths(home, rows, deps), { cleared: 0, skipped: 1 }, state);
  }
});

test('the write skips a card whose stored path changed, or that closed, since the read', async () => {
  const { home, fixture, store, card, deps } = world();
  const moved = card('moved', path.join(fixture.trees, 'gone'));
  const closed = card('closed', path.join(fixture.trees, 'gone2'));
  const rows = await planWorktreePaths(home, deps);
  const elsewhere = path.join(fixture.trees, 'elsewhere');
  store.link(moved, { worktree: elsewhere });
  store.drop(closed, 'test');
  assert.deepEqual(writeWorktreePaths(home, rows, deps), { cleared: 0, skipped: 2 });
  assert.equal(store.items().find((one) => one.id === moved)!.worktree, elsewhere);
});

test('the write never clears a report row: a folder on disk that git does not list', async () => {
  const { home, fixture, store, card, deps } = world();
  const unlisted = path.join(fixture.trees, 'not-git');
  mkdirSync(unlisted);
  const id = card('unlisted', unlisted);
  const gone = card('gone', path.join(fixture.trees, 'gone'));
  const rows = await planWorktreePaths(home, deps);
  assert.deepEqual(writeWorktreePaths(home, rows, deps), { cleared: 1, skipped: 0 });
  assert.equal(store.items().find((one) => one.id === id)!.worktree, unlisted);
  assert.equal(store.items().find((one) => one.id === gone)!.worktree, null);
});

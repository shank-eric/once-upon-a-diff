import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { dispatchRun, moveBranch, startRun } from '../src/features/runs/service.ts';

/*
 * The writers of a card's recorded link to its work (`attach`, ADR-25): dispatch, `agent start --card` and `backlog branch` each write one
 * (none when the card already has it).
 */

const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;
const REPO = 'acme/widgets';

const attachRows = (home: string) =>
  readFileSync(`${home}/backlog.jsonl`, 'utf8')
    .split('\n')
    .filter((line) => line.includes('"op":"attach"'));

test('dispatch records the attach of an open card, once; a hold put on it after keeps it', async () => {
  const home = tmp('attach-dispatch');
  const fixture = worktreeFixture();
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A card', repo: REPO, branch: 'feat/x' });
  const input = {
    card: item.id,
    role: 'author' as const,
    cwd: fixture.main,
    session: SESSION,
    task: 'build it',
    check: 'it passes',
  };
  await dispatchRun(home, input);
  assert.equal(attachRows(home).length, 1);
  const found = store.items()[0]!;
  assert.equal(found.state, 'open', 'dispatch starts no card');
  assert.equal(found.attached?.branch, 'feat/x');
  fixture.add('feat/x');
  await dispatchRun(home, { ...input, role: 'critic', name: 'review-again', task: 'review it' });
  assert.equal(attachRows(home).length, 1, 'the same attach is not written twice');
  store.hold(item.id, true, 'cli', 'waiting');
  assert.equal(store.items()[0]!.attached?.branch, 'feat/x', 'a hold keeps the attach');
});

test('a run started on a card of an agent records its attach; a research run records none', async () => {
  const home = tmp('attach-start');
  const store = new BacklogStore(home);
  const made = store.add({ title: 'Agent card', repo: REPO, branch: 'feat/y', source: 'agent' });
  await startRun(home, {
    name: 'ou-a',
    sid: SID,
    task: 't',
    cwd: tmp('cwd'),
    card: made.id,
    role: 'author',
  });
  assert.equal(store.items()[0]!.attached?.branch, 'feat/y');
  const research = store.add({ title: 'Look', repo: REPO, branch: 'feat/z' });
  store.research(research.id, true);
  await startRun(home, {
    name: 'ou-r',
    sid: SID,
    task: 't',
    cwd: tmp('cwd'),
    card: research.id,
    role: 'research',
  });
  assert.equal(store.items().find((one) => one.id === research.id)!.attached ?? null, null);
});

test('a critic, helper or plan run on a card records no attach: only an author, fixer or storyteller does', async () => {
  const home = tmp('attach-roles');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Planned', repo: REPO, branch: 'feat/planned' });
  for (const [name, role] of [
    ['ou-critic', 'critic'],
    ['ou-helper', 'helper'],
  ] as const) {
    await startRun(home, { name, sid: SID, task: 't', cwd: tmp('cwd'), card: item.id, role });
  }
  assert.equal(store.items()[0]!.attached ?? null, null);
  await startRun(home, {
    name: 'ou-fix',
    sid: SID,
    task: 't',
    cwd: tmp('cwd'),
    card: item.id,
    role: 'fixer',
  });
  assert.equal(store.items()[0]!.attached?.branch, 'feat/planned');
});

test('backlog branch attaches a card whose branch was already the one given, and writes nothing twice', () => {
  const home = tmp('attach-move');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A card', repo: REPO, branch: 'feat/x' });
  moveBranch(home, item.id, 'feat/x');
  assert.equal(attachRows(home).length, 1);
  moveBranch(home, item.id, 'feat/x');
  assert.equal(attachRows(home).length, 1);
  moveBranch(home, item.id, 'feat/new');
  assert.equal(store.items()[0]!.attached?.branch, 'feat/new');
});

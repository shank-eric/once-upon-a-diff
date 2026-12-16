import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import {
  attachLines,
  backfillAttach,
  dispatchRun,
  moveBranch,
  startRun,
} from '../src/features/runs/service.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

/*
 * The writers of a card's recorded link to its work (`attach`, ADR-25): dispatch, `agent start --card` and `backlog branch` each write one
 * (none when the card already has it), and `card backfill --attach` records the link of cards the board used to join by a guess.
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

test('backfill --attach: a dry run by default says what each card would attach and ride on and lists the rest; --write records it', async () => {
  const home = tmp('attach-backfill');
  const store = new BacklogStore(home);
  const ran = store.add({ title: 'Ran', repo: REPO, branch: 'feat/ran' });
  const landed = store.add({ title: 'Landed', repo: REPO, branch: 'feat/landed' });
  store.link(landed.id, { pr: 4 });
  store.start(landed.id, { branch: 'feat/landed', repo: REPO });
  const withPr = store.add({ title: 'PR', repo: REPO, branch: 'feat/pr' });
  store.link(withPr.id, { pr: 5 });
  const branchless = store.add({ title: 'No branch', repo: REPO });
  const idle = store.add({ title: 'Nothing', repo: REPO, branch: 'feat/idle' });
  const told = store.add({ title: 'Story told', repo: REPO, branch: 'feat/told' });
  mkdirSync(`${home}/story-told`, { recursive: true });
  writeFileSync(
    `${home}/story-told/meta.json`,
    JSON.stringify({ kind: 'local', branch: 'feat/told', title: 'Story told' }),
  );
  writeFileSync(`${home}/story-told/chapters.json`, JSON.stringify({ title: 'T', chapters: [] }));
  indexStory(home, 'story-told', `${home}/story-told`);
  const runs = new AgentRegistry(home);
  for (const [name, card] of [
    ['ou-ran', ran.id],
    ['ou-none', branchless.id],
  ] as const) {
    runs.start({ sid: SID, name, kind: 'author', task: 't', card });
  }
  const dry = backfillAttach(home);
  assert.deepEqual(
    dry.plans.map((plan) => [plan.id, plan.branch, plan.ridesOn]),
    [
      [ran.id, 'feat/ran', 'the work card on feat/ran'],
      [withPr.id, 'feat/pr', "PR #5's work card (none if that PR is closed)"],
    ],
  );
  assert.deepEqual(
    dry.listed.map((one) => one.id),
    [branchless.id, told.id],
  );
  assert.match(
    attachLines(dry, false).join('\n'),
    /would attach \(a dry run: --write records them\) 2 cards; 2 listed/,
  );
  assert.equal(attachRows(home).length, 0, 'a dry run writes nothing');
  const done = backfillAttach(home, { write: true });
  assert.equal(done.plans.length, 2);
  assert.match(attachLines(done, true)[0]!, /^attached 2 cards; 2 listed, not attached$/);
  const byId = Object.fromEntries(store.items().map((one) => [one.id, one]));
  assert.equal(byId[ran.id]!.attached?.branch, 'feat/ran');
  assert.equal(byId[withPr.id]!.attached?.branch, 'feat/pr');
  assert.equal(byId[idle.id]!.attached ?? null, null, 'a card with no sign of work is left');
  assert.equal(
    byId[told.id]!.attached ?? null,
    null,
    'a card with a story on its branch and no run is listed, never attached',
  );
  assert.equal(byId[branchless.id]!.attached ?? null, null);
  assert.equal(backfillAttach(home, { write: true }).plans.length, 0, 'safe to repeat');
});

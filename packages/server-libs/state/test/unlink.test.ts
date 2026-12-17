/*
 * `unlink` clears the worktree a card stored, only when it still names that folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { BacklogStore, foldBacklog } from '../src/queues/backlog/index.ts';

const store = () => new BacklogStore(tmp('unlink'));
const cardOf = (backlog: BacklogStore, id: string) => backlog.items().find((one) => one.id === id)!;

test('unlink clears the stored worktree when the card still names that folder', () => {
  const backlog = store();
  const card = backlog.add({
    title: 'a',
    repo: 'acme/widgets',
    branch: 'feat/x',
    worktree: '/d/wt',
  });
  backlog.unlink(card.id, '/d/wt', 'clean-up');
  assert.equal(cardOf(backlog, card.id).worktree, null);
});

test('unlink leaves a card that has since stored another folder, and appends nothing', () => {
  const backlog = store();
  const card = backlog.add({
    title: 'a',
    repo: 'acme/widgets',
    branch: 'feat/x',
    worktree: '/d/wt',
  });
  const before = readFileSync(backlog.file, 'utf8');
  backlog.unlink(card.id, '/d/other', 'clean-up');
  assert.equal(cardOf(backlog, card.id).worktree, '/d/wt');
  assert.equal(readFileSync(backlog.file, 'utf8'), before);
});

test('unlink does not touch a landed or dropped card, and a link can set the path again after it', () => {
  const backlog = store();
  const landed = backlog.add({
    title: 'l',
    repo: 'acme/widgets',
    branch: 'feat/l',
    worktree: '/d/l',
  });
  backlog.done(landed.id, {});
  backlog.unlink(landed.id, '/d/l', 'clean-up');
  assert.equal(cardOf(backlog, landed.id).worktree, '/d/l');
  const open = backlog.add({
    title: 'o',
    repo: 'acme/widgets',
    branch: 'feat/o',
    worktree: '/d/o',
  });
  backlog.unlink(open.id, '/d/o', 'clean-up');
  backlog.link(open.id, { worktree: '/d/o2' });
  assert.equal(cardOf(backlog, open.id).worktree, '/d/o2');
});

test('the fold reads an unlink row', () => {
  const rows = [
    {
      op: 'add',
      id: 'bl_card000001',
      title: 'A',
      repo: 'a/b',
      branch: 'f',
      worktree: '/d/wt',
      by: 'cli',
      at: '2026-11-02T08:00:00.000Z',
    },
    {
      op: 'unlink',
      id: 'bl_card000001',
      worktree: '/d/wt',
      by: 'cli',
      at: '2026-11-02T09:00:00.000Z',
    },
  ];
  assert.equal(foldBacklog(rows.map((row) => JSON.stringify(row)).join('\n'))[0]!.worktree, null);
});

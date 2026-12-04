/*
 * A fixer's card is found by id among every stored card (ADR-29), so an agent's card counts as one. A dropped card, an agent's
 * included, owes no retell and carries no approval: its storyteller is not run, as for a listed card that was dropped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git } from '@once-upon-a-diff/test-kit/git';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { retellOwed } from '../src/features/review/carry-approval.ts';

const commitFile = (repo: string, name: string): void => {
  writeFileSync(path.join(repo, name), `${name}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', name);
};

/** A told story of `feature`, then a real change on top of it, and an agent's card on that branch. */
function toldThenChanged() {
  const home = tmp('home');
  const repo = tmp('repo');
  git(repo, 'init', '-q', '-b', 'trunk');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  commitFile(repo, 'base.txt');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'switch', '-q', '-c', 'feature');
  commitFile(repo, 'f1.txt');
  const { dir } = createLocalStory({ home, repo, base, head: 'feature' });
  const metaPath = path.join(dir, 'meta.json');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  writeFileSync(metaPath, JSON.stringify({ ...meta, told_head_oid: meta.head_oid }));
  commitFile(repo, 'f2.txt');
  const store = new BacklogStore(home);
  const card = store.add({
    title: 'made by an agent',
    source: 'agent',
    repo: 'acme/widgets',
    branch: 'feature',
  });
  const run = {
    role: 'fixer',
    state: 'done',
    card: card.id,
    repo: 'acme/widgets',
    branch: 'feature',
    name: 'fix-feature',
  } as unknown as LedgerAgent;
  return { home, store, card, run };
}

test('retellOwed finds an unlisted agent card by id, and owes nothing once the card is dropped', async () => {
  const { home, store, card, run } = toldThenChanged();
  assert.equal(await retellOwed(home, run), card.id, 'the agent card is found: a change is owed');
  store.drop(card.id, 'test');
  assert.equal(await retellOwed(home, run), null, 'a dropped agent card owes no retell');
});

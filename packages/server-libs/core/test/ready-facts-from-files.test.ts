import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { readyFactsFromFiles, typedPrOf } from '../src/features/cards/ready-facts.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';

// the Ready facts of a card, rebuilt from github-answers.json and the checkout its author ran in
const item = { repo: 'acme/widgets', branch: 'feature', pr: null };
const NOW = Date.parse('2026-12-07T15:00:00Z');
const author = (cwd: string | null) =>
  ({ kind: 'author', cwd, state: 'done', started: new Date(NOW) }) as unknown as LedgerAgent;
const answers = (home: string, when: number, pr: unknown) =>
  writeJson(path.join(home, 'github-answers.json'), {
    version: 1,
    branches: { 'acme/widgets@feature': { at: when, pr } },
    prs: {},
    requested: null,
  });

test('no answer and no checkout read as unknown', () => {
  const found = readyFactsFromFiles(tmp('home'), item, [author(null)], NOW);
  assert.deepEqual(found.facts, { pr: 'unknown', pushed: null });
  assert.equal(found.answeredAt, null);
});

test('an open PR, a no-PR answer and a stale answer', () => {
  const home = tmp('home');
  answers(home, NOW - 1000, { number: 7, state: 'open', merged_at: null });
  const open = readyFactsFromFiles(home, item, [], NOW);
  assert.equal(open.facts.pr, 'open');
  assert.equal(open.prNumber, 7);
  answers(home, NOW - 1000, null);
  assert.equal(readyFactsFromFiles(home, item, [], NOW).facts.pr, 'none');
  answers(home, NOW - 8 * 24 * 3600 * 1000, null);
  assert.equal(readyFactsFromFiles(home, item, [], NOW).facts.pr, 'unknown');
});

test('pushed is read from the checkout of the latest work run', () => {
  const { repo } = localRepo();
  const home = tmp('home');
  const run = [author(repo)];
  assert.equal(readyFactsFromFiles(home, item, run, NOW).unpushed, 3);
  assert.equal(readyFactsFromFiles(home, item, run, NOW).facts.pushed, false);
  const remote = tmp('remote');
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'feature');
  const pushed = readyFactsFromFiles(home, item, run, NOW);
  assert.equal(pushed.unpushed, 0);
  assert.equal(pushed.facts.pushed, true);
});

test('a PR number only on the latest work run is read as the board reads it', () => {
  const home = tmp('home');
  writeJson(path.join(home, 'github-answers.json'), {
    version: 1,
    branches: {},
    prs: {
      'acme/widgets#7': {
        at: NOW - 1000,
        info: { number: 7, state: 'open', merged_at: null },
      },
    },
    requested: null,
  });
  const typed = { ...author(null), result: { pr: 7 } } as unknown as LedgerAgent;
  assert.equal(readyFactsFromFiles(home, item, [typed], NOW).facts.pr, 'open');
  assert.equal(readyFactsFromFiles(home, item, [author(null)], NOW).facts.pr, 'unknown');
});

const prInfo = (number: number, state: string, branch: string) => ({
  at: NOW - 1000,
  info: { number, state, branch, merged_at: state === 'merged' ? '2026-12-01T00:00:00Z' : null },
});
const withPrs = (home: string, prs: Record<string, unknown>) =>
  writeJson(path.join(home, 'github-answers.json'), {
    version: 1,
    branches: { 'acme/widgets@feature': { at: NOW - 1000, pr: null } },
    prs,
    requested: null,
  });

test('a restarted card’s landed PR on another branch is not its PR; a run’s newer number is read first', () => {
  const home = tmp('home');
  withPrs(home, {
    'acme/widgets#5': prInfo(5, 'merged', 'feature-old'),
    'acme/widgets#9': prInfo(9, 'open', 'feature'),
  });
  const landed = { ...item, pr: 5 };
  const restarted = readyFactsFromFiles(home, landed, [author(null)], NOW);
  assert.equal(restarted.facts.pr, 'none');
  assert.equal(restarted.prNumber, null);
  const typed = { ...author(null), result: { pr: 9 } } as unknown as LedgerAgent;
  assert.equal(readyFactsFromFiles(home, landed, [typed], NOW).prNumber, 9);
  const reset = { ...item, pr: 5, reset_at: '2026-12-02' };
  assert.equal(typedPrOf(reset, [author(null)]), null);
  assert.equal(typedPrOf(reset, [typed]), 9);
});

test('an open PR on another head branch is still the card’s PR', () => {
  const home = tmp('home');
  withPrs(home, { 'acme/widgets#7': prInfo(7, 'open', 'renamed') });
  const facts = readyFactsFromFiles(home, { ...item, pr: 7 }, [author(null)], NOW);
  assert.equal(facts.facts.pr, 'open');
  assert.equal(facts.prNumber, 7);
});

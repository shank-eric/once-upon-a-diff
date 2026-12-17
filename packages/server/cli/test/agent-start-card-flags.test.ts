import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { runVerb, tmp } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { agentsFile } from '@once-upon-a-diff/state/records/agents/read';

// `agent start --card` hands each typed flag to the run: a card with no branch takes --branch, the flags a card answers are refused.
const SID = 'abcdef01';
const start = (home: string, name: string, ...args: string[]) =>
  runVerb(home, ['agent', 'start', name, '--sid', SID, '--task', 't', ...args]);

test('a card with no branch takes a typed --branch from the run, and the run starts on it', async () => {
  const home = tmp('start-card-typed-branch');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A job', repo: 'acme/widgets' });
  const started = await start(
    home,
    'ou-t',
    '--role',
    'author',
    '--card',
    item.id,
    '--branch',
    'feat/typed',
  );
  assert.equal(started.code, 0, started.stderr);
  assert.equal(store.items()[0].branch, 'feat/typed');
  assert.equal(new AgentRegistry(home).agents()[0].branch, 'feat/typed');
});

test('beside --card, --repo --branch --pr --lane are each named in the refusal, and nothing is written', async () => {
  const home = tmp('start-card-typed-flags');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A job', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/x', repo: 'acme/widgets' });
  const typed = await start(
    home,
    'ou-a',
    '--role',
    'author',
    '--card',
    item.id,
    '--repo',
    'acme/widgets',
    '--branch',
    'feat/x',
    '--pr',
    '7',
    '--lane',
    'widgets',
  );
  assert.notEqual(typed.code, 0);
  for (const flag of ['--repo', '--branch', '--pr', '--lane']) {
    assert.match(typed.stderr, new RegExp(`${flag}[ ,]`), flag);
  }
  assert.match(typed.stderr, /not taken with --card/);
  assert.equal(existsSync(agentsFile(home)), false, 'a refused start writes no row');
});

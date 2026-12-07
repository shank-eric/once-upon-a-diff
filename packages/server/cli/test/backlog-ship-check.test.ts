/** `backlog ship-check` (what deploy-local.sh asks before its gates): a commit whose card waits for a base is refused unless that base landed or is an earlier commit of the batch. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { runVerb, tmp } from './helpers.ts';

const SID = 'abcdef01';

/** Two commits on a base (`first`, `second`), a card for each (`second`'s card waits for `first`'s), each with a finished run recording its commit. */
function stack() {
  const home = tmp('ship-check-home');
  const { repo, base } = localRepo();
  const second = git(repo, 'rev-parse', 'HEAD');
  const first = git(repo, 'rev-parse', 'HEAD~1');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const lower = store.add({ title: 'The base card', repo: 'acme/widgets' });
  const upper = store.add({ title: 'The child card', repo: 'acme/widgets' });
  store.after(upper.id, lower.id);
  for (const [name, card, commit] of [
    ['ou-base', lower.id, first],
    ['ou-child', upper.id, second],
  ]) {
    registry.start({ name, sid: SID, kind: 'author', task: 'build', card });
    registry.finish(name, { sid: SID, result: { commit, card } });
  }
  const check = (...shas: string[]) =>
    runVerb(home, ['backlog', 'ship-check', ...shas, '--from', base], {}, repo);
  return { store, lower, check, first, second, repo, base };
}

test('ship-check refuses a child whose base has not landed and is not in the batch, naming the base', async () => {
  const { check, second, lower } = stack();
  const refused = await check(second);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, new RegExp(`ships after ${lower.id}`));
});

test('ship-check allows the base then its child in one batch, and refuses the child before its base', async () => {
  const { check, first, second } = stack();
  const ordered = await check(first, second);
  assert.equal(ordered.code, 0, ordered.stderr);
  const backwards = await check(second, first);
  assert.notEqual(backwards.code, 0, 'a base later in the batch does not count');
});

test('ship-check allows a child once its base landed, and a commit no card matches', async () => {
  const { check, second, store, lower, repo } = stack();
  store.done(lower.id, { sha: 'abc1234' });
  const landed = await check(second);
  assert.equal(landed.code, 0, landed.stderr);
  const stranger = await runVerb(
    tmp('ship-check-empty'),
    ['backlog', 'ship-check', second, '--from', 'HEAD~1'],
    {},
    repo,
  );
  assert.equal(stranger.code, 0, stranger.stderr);
});

test('ship-check matches a cherry-picked copy of a card commit as `backlog land` does', async () => {
  const { check, second, lower, repo, base } = stack();
  git(repo, 'checkout', '-q', '-b', 'pick', base);
  writeFileSync(path.join(repo, 'unrelated.txt'), 'context that moves the pick\n');
  git(repo, 'add', 'unrelated.txt');
  git(repo, 'commit', '-q', '-m', 'unrelated');
  git(repo, 'cherry-pick', second);
  const picked = git(repo, 'rev-parse', 'HEAD');
  assert.notEqual(picked, second);
  const refused = await check(picked);
  assert.notEqual(refused.code, 0, 'the pick carries the child card, so its base must ship first');
  assert.match(refused.stderr, new RegExp(`ships after ${lower.id}`));
});

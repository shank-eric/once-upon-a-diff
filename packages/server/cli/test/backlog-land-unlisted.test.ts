/** `backlog land` closes a card an agent made (source agent, never adopted) whose finish commit went live: cards are found by id in every stored card, not the listed ones (ADR-29). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { runVerb, tmp } from './helpers.ts';

const SID = 'abcdef01';

test('land closes an unlisted agent card whose finish commit is in the range, and reports no open agent card', async () => {
  const home = tmp('land-unlisted-home');
  const { repo, base } = localRepo();
  const tip = git(repo, 'rev-parse', 'HEAD');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const agent = store.add({ title: 'made by an agent', source: 'agent' });
  const idle = store.add({ title: 'an agent card with no commit', source: 'agent' });
  registry.start({ name: 'ou-agent', sid: SID, kind: 'author', task: 'build', card: agent.id });
  registry.finish('ou-agent', { sid: SID, result: { commit: tip, card: agent.id } });
  registry.start({ name: 'ou-idle', sid: SID, kind: 'author', task: 'build', card: idle.id });
  const landed = await runVerb(home, ['backlog', 'land', '--from', base, '--to', tip], {}, repo);
  assert.equal(landed.code, 0, landed.stderr);
  assert.match(landed.stdout, new RegExp(`${agent.id} done at ${tip}`));
  assert.doesNotMatch(
    landed.stdout,
    /still open/,
    'an agent card that did not land is not reported',
  );
  const found = store.items().find((one) => one.id === agent.id);
  assert.equal(found?.landed_sha, tip);
  assert.equal(found?.source, 'agent', 'landing does not list it');
  assert.equal(store.items().find((one) => one.id === idle.id)?.landed_at, null);
});

test('branch and done work on an unlisted agent card with no adopt first', async () => {
  const home = tmp('verbs-unlisted-home');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const agent = store.add({ title: 'made by an agent', source: 'agent', branch: 'feat/old' });
  registry.start({ name: 'ou-agent', sid: SID, kind: 'author', task: 'build', card: agent.id });
  const moved = await runVerb(home, ['backlog', 'branch', agent.id, 'feat/new']);
  assert.equal(moved.code, 0, moved.stderr);
  assert.match(moved.stdout, /feat\/old -> feat\/new/);
  assert.equal(store.items().find((one) => one.id === agent.id)?.branch, 'feat/new');
  const done = await runVerb(home, ['backlog', 'done', agent.id, '--sha', 'abc1234']);
  assert.equal(done.code, 0, done.stderr);
  const found = store.items().find((one) => one.id === agent.id);
  assert.equal(found?.landed_sha, 'abc1234');
  assert.equal(found?.source, 'agent', 'the verbs do not list it');
});

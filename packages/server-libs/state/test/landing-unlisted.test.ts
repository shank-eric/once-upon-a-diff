/* landItems lands a card an agent made (never listed) whose finish commit is in the range; only a listed card is reported as open work. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '../src/queues/backlog/backlog/index.ts';
import { AgentRegistry } from '../src/records/agents/registry/index.ts';
import { landItems, recordedTips } from '../src/queues/backlog/landing.ts';

const SID = 'abcdef01';

function world() {
  const home = tmp('land-unlisted-home');
  const { repo, base } = localRepo();
  const tip = git(repo, 'rev-parse', 'HEAD');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const land = (target: string) =>
    landItems({
      repo,
      repoName: 'acme/widgets',
      items: store.items(),
      tips: recordedTips(registry.events()),
      range: { from: base, to: target, picked: [] },
      agents: registry.agents(),
    });
  return { base, tip, store, registry, land };
}

test('an unlisted agent card whose finish commit is in the range lands', () => {
  const { tip, store, registry, land } = world();
  const agent = store.add({ title: 'made by an agent', source: 'agent' });
  registry.start({ name: 'ou-agent', sid: SID, kind: 'author', task: 'build', card: agent.id });
  registry.finish('ou-agent', { sid: SID, result: { commit: tip, card: agent.id } });
  const result = land(tip);
  assert.deepEqual(
    result.landed.map((one) => [one.item.id, one.sha]),
    [[agent.id, tip]],
  );
  assert.deepEqual(result.open, []);
});

test('a card that did not land is open work only when a person listed it, not when an agent made it', () => {
  const { base, tip, store, registry, land } = world();
  const agent = store.add({ title: 'made by an agent', source: 'agent' });
  const listed = store.add({ title: 'listed', repo: 'acme/widgets' });
  for (const [name, card] of [
    ['ou-agent', agent.id],
    ['ou-listed', listed.id],
  ]) {
    registry.start({ name, sid: SID, kind: 'author', task: 'build', card });
    registry.finish(name, { sid: SID, result: { commit: tip, card } });
  }
  // the range ends before the commit: neither landed
  const result = land(base);
  assert.deepEqual(result.landed, []);
  assert.deepEqual(
    result.open.map((one) => one.item.id),
    [listed.id],
  );
});

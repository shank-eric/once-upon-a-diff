/** `backlog drop ID --into CARD` closes a card an agent made (source agent, never adopted), as it closes a listed one. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { runVerb, tmp } from './helpers.ts';

const SID = 'abcdef01';

test('drop --into moves the runs off an agent card and drops it, without listing it', async () => {
  const home = tmp('drop-into-agent-home');
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const made = store.add({ title: 'made by an agent', source: 'agent' });
  const target = store.add({ title: 'the real card' });
  registry.start({ name: 'ou-agent', sid: SID, kind: 'author', task: 'build', card: made.id });
  registry.finish('ou-agent', { sid: SID });
  const moved = await runVerb(home, ['backlog', 'drop', made.id, '--into', target.id]);
  assert.equal(moved.code, 0, moved.stderr);
  assert.match(moved.stdout, /moved 1 run onto/);
  assert.equal(registry.agents().find((one) => one.name === 'ou-agent')?.card, target.id);
  const found = store.items().find((one) => one.id === made.id);
  assert.equal(found?.state, 'dropped');
  assert.equal(found?.source, 'agent');
  assert.ok(!store.listed().some((one) => one.id === made.id));
});

/** `card status` for a card that waits on a base (`backlog after`): freed by the same signs the board reads (core's `releasedForReview`), the ones the files hold. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';

const SID = 'abcdef02';
const HEAD = 'a'.repeat(40);

/** A base and a child waiting for it, each built with its critic passed; `config` is the home's settings. */
function stack(config: Record<string, unknown> = {}) {
  const home = tmp('card-released-home');
  writeJson(path.join(home, 'config.json'), config);
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  const base = store.add({ title: 'The base', repo: 'acme/widgets' });
  const child = store.add({ title: 'The child', repo: 'acme/widgets' });
  store.start(base.id, { branch: 'feat/base' });
  store.start(child.id, { branch: 'feat/child' });
  store.after(child.id, base.id);
  for (const [name, card, branch] of [
    ['base', base.id, 'feat/base'],
    ['child', child.id, 'feat/child'],
  ]) {
    registry.start({ name: `build-${name}`, sid: SID, kind: 'author', task: 'build', card });
    registry.finish(`build-${name}`, { sid: SID, result: { branch, commit: 'abc1234', card } });
    registry.start({ name: `review-${name}`, sid: SID, kind: 'critic', task: 'review', card });
    registry.finish(`review-${name}`, { sid: SID, findings: 0 });
  }
  const status = async () => {
    const result = await runVerb(home, ['card', 'status', child.id, '--json']);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { home, status, child, base, store };
}

test('card status holds a card whose base has no sign of approval, row 5a', async () => {
  const { status } = stack();
  const shown = await status();
  assert.equal(shown.row, '5a');
  assert.equal(shown.column, 'hold');
  assert.equal(shown.ships_after, null);
});

test('card status frees a card whose base has a local story approved at its head', async () => {
  const { home, status, base, store } = stack();
  store.link(base.id, { story: 'story-base' });
  writeJson(path.join(home, 'story-base', 'meta.json'), {
    card: base.id,
    kind: 'local',
    repo_path: '/work/widgets',
    repo_name: 'widgets',
    base: 'origin/main',
    head: 'HEAD',
    head_oid: HEAD,
    branch: 'feat/base',
    title: 'Local base',
    built_at: new Date().toISOString(),
  });
  writeJson(path.join(home, 'story-base', 'chapters.json'), { title: 'Base', chapters: [] });
  indexStory(home, 'story-base', path.join(home, 'story-base'));
  writeJson(path.join(home, 'state', 'story-base', 'review.json'), {
    approval: { at: new Date().toISOString(), head_oid: HEAD, base_oid: null },
  });
  const shown = await status();
  assert.notEqual(shown.row, '5a');
  assert.equal(shown.ships_after, 'The base');
});

test('card status frees a card whose base is Ready to ship (a repo that skips review)', async () => {
  const { status } = stack({ repos: { widgets: { skips_review: true } } });
  const shown = await status();
  assert.notEqual(shown.row, '5a');
  assert.equal(shown.ships_after, 'The base');
});

test('card status still holds for a base whose only sign could be an approving PR review, and says that it does not read it', async () => {
  const { home, child } = stack();
  const text = await runVerb(home, ['card', 'status', child.id]);
  assert.match(text.stdout, /rule: 5a/);
  assert.match(text.stdout, /approving PR review on the base is not read here/);
});

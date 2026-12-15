/** The board and `card status` read a live helper on a built card as Agent checks, whatever story or PR it has; a helper silent for an hour holds nothing; one on an unbuilt card changes nothing. */
import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { NOW, checkoutOf, localStory } from '@once-upon-a-diff/state/test/board-fixtures';
import { Board } from '../src/index.ts';
import { registrySource } from '../src/sessions/sources.ts';
import { fakeWatcher } from './board-fixtures.ts';
import path from 'node:path';

const SID = 'abcdef01';
const HEAD = 'a'.repeat(40);
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60000);

type Story = 'none' | 'unreviewed' | 'approved';

function setup(options: { built: boolean; story: Story; pr?: boolean }) {
  const home = tmp('board-helper-holds');
  const checkout = checkoutOf('widgets', 'feat/h');
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Helped', repo: 'acme/widgets' });
  store.start(item.id, { branch: 'feat/h' });
  const registry = new AgentRegistry(home);
  registry.start({
    name: 'build-h',
    sid: SID,
    kind: 'author',
    card: item.id,
    task: 't',
    at: later(-300),
  });
  if (options.built) {
    registry.finish('build-h', {
      sid: SID,
      result: { branch: 'feat/h', commit: 'abc1234', card: item.id },
      at: later(-290),
    });
    registry.start({
      name: 'review-h',
      sid: SID,
      kind: 'critic',
      card: item.id,
      task: 'r',
      at: later(-280),
    });
    registry.finish('review-h', { sid: SID, findings: 0, at: later(-270) });
  } else {
    registry.finish('build-h', { sid: SID, outcome: 'plan: ready', at: later(-290) });
  }
  if (options.story !== 'none') {
    localStory(home, 'local-h', checkout, 'feat/h', {
      built_at: later(-200).toISOString(),
      head_oid: HEAD,
    });
    if (options.story === 'approved') {
      writeJson(path.join(home, 'state', 'local-h', 'review.json'), {
        approval: { at: later(-100).toISOString(), head_oid: HEAD, base_oid: null },
      });
    }
  }
  const helper = (minutes: number) =>
    registry.start({
      name: 'test-h',
      sid: SID,
      kind: 'helper',
      card: item.id,
      task: 't',
      at: later(minutes),
    });
  const column = async (minutes: number) => {
    const { watcher } = fakeWatcher(
      options.pr ? [] : [],
      options.pr ? { 'acme/widgets@feat/h': { number: 9, state: 'open', merged_at: null } } : {},
    );
    const board = new Board(home, new StoryStore({ home }), watcher, new Builds(home), {
      source: registrySource,
      now: () => later(minutes),
    });
    const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
    const mine = cards.filter(
      (card) =>
        card.id === `backlog:${item.id}` || card.from_backlog?.some((one) => one.id === item.id),
    );
    assert.equal(
      mine.length,
      1,
      JSON.stringify(cards.map((card) => [card.id, card.kind, card.column])),
    );
    return mine[0].column;
  };
  return { helper, column, registry };
}

for (const story of ['none', 'unreviewed', 'approved'] as const) {
  test(`board: a live helper on a built card with ${story} story is Agent checks; silent 61 minutes it holds nothing`, async () => {
    const { helper, column } = setup({ built: true, story });
    const resting = await column(0);
    assert.notEqual(resting, 'checks');
    helper(-1);
    assert.equal(await column(0), 'checks');
    assert.equal(await column(59), 'checks');
    assert.equal(await column(61), resting);
  });
}

test('board: a live helper on a built card with an open PR is Agent checks', async () => {
  const { helper, column } = setup({ built: true, story: 'none', pr: true });
  const resting = await column(0);
  helper(-1);
  assert.equal(await column(0), 'checks');
  assert.equal(await column(61), resting);
});

test('board: a helper on an unbuilt card never reads Agent checks', async () => {
  for (const story of ['none', 'unreviewed'] as const) {
    const { helper, column } = setup({ built: false, story });
    const without = await column(0);
    helper(-1);
    assert.notEqual(await column(0), 'checks', story);
    assert.notEqual(without, 'checks', story);
  }
});

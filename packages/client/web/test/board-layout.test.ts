import './dom-env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BoardCard, BoardData } from '@once-upon-a-diff/contracts/types';

const { arrange } = await import('../public/board/columns/layout.ts');

const prCard = (sessions: { listed?: true }[]) =>
  ({
    id: 'pr',
    kind: 'work',
    column: 'pr_open',
    pr: { mine: false },
    sessions,
    agents: [],
  }) as unknown as BoardCard;

const board = (card: BoardCard) =>
  ({ lanes: [{ name: 'acme/widgets', cards: [card] }], blank: [] }) as unknown as BoardData;

test('Hide on author hides someone else’s PR that only a listed session is on, and keeps one a session decides', () => {
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const onlyListed = arrange(board(prCard([{ listed: true }])), true, NOW);
  assert.equal(onlyListed.cards.length, 0);
  assert.equal(onlyListed.onAuthorCount, 1);
  const decided = arrange(board(prCard([{ listed: true }, {}])), true, NOW);
  assert.equal(decided.cards.length, 1);
  assert.equal(decided.onAuthorCount, 0);
});

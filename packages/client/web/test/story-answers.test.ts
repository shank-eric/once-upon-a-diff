import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerBits } from '../public/board/columns/story-answers.ts';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';

const card = (
  column: BoardCard['column'],
  story: Partial<NonNullable<BoardCard['story']>> | null,
): Pick<BoardCard, 'column' | 'story'> => ({
  column,
  story: story && {
    id: 's',
    kind: 'pr',
    url: 'https://github.com/acme/widgets/pull/7/changes',
    reviewed: false,
    unread: false,
    unread_answers: 0,
    approved_at: null,
    ...story,
  },
});

test('a card with unread answers says how many, offers the story, and opens it with the Ask dock', () => {
  const none = answerBits(card('back', {}));
  assert.deepEqual([none.chip, none.hash, none.tone], [null, '', 'quiet']);
  const one = answerBits(card('back', { unread_answers: 1 }));
  assert.equal(one.chip, '1 unread answer');
  assert.equal(one.hash, '#ou-ask');
  assert.equal(one.tone, 'loud', 'a PR card in Back to you can open its story for an answer');
  const two = answerBits(card('ready', { kind: 'local', url: null, unread_answers: 2 }));
  assert.equal(two.chip, '2 unread answers');
});

test('the answer is still on the card in PR open: a chip and Open story', () => {
  const bits = answerBits(card('pr_open', { unread_answers: 1 }));
  assert.equal(bits.chip, '1 unread answer');
  assert.equal(bits.tone, 'loud');
});

test('a card in Error still offers its story', () => {
  assert.equal(answerBits(card('error', {})).tone, 'loud');
});

test('a story is offered quietly in every column the button does not cover; ship is loud only when approved', () => {
  const local = { kind: 'local' as const, url: null };
  for (const column of [
    'done',
    'working',
    'checks',
    'pr_open',
    'hold',
    'waiting',
    'back',
    'ship',
  ] as const) {
    assert.equal(answerBits(card(column, local)).tone, 'quiet', column);
  }
  for (const column of ['ready', 'error'] as const) {
    assert.equal(answerBits(card(column, local)).tone, 'loud', column);
  }
  assert.equal(
    answerBits(card('ship', { ...local, approved_at: '2026-01-01T00:00:00Z' })).tone,
    'loud',
  );
  assert.equal(answerBits(card('working', null)).tone, null, 'no story');
});

test('a storyless review is opened by Review (none), unless the card draws no Review or an answer waits', () => {
  const review = { branch: 'b', path: '/wt/b' };
  const storyless = { storyless: true as const };
  for (const column of ['ready', 'error', 'working'] as const) {
    assert.equal(answerBits({ ...card(column, storyless), review }).tone, null, column);
  }
  assert.equal(answerBits(card('ready', storyless)).tone, 'loud', 'an open PR: no Review button');
  assert.equal(answerBits(card('working', storyless)).tone, null, 'not the next step');
  const asked = answerBits({ ...card('ready', { ...storyless, unread_answers: 1 }), review });
  assert.deepEqual([asked.tone, asked.hash], ['loud', '#ou-ask']);
});

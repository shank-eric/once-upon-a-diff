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
  assert.deepEqual([none.chip, none.note, none.hash, none.openable], [null, null, '', false]);
  const one = answerBits(card('back', { unread_answers: 1 }));
  assert.equal(one.chip, '1 unread answer');
  assert.match(
    one.note!,
    /Claude answered a question you asked in the story\. Open the story to read it\./,
  );
  assert.equal(one.hash, '#ou-ask');
  assert.equal(one.openable, true, 'a PR card in Back to you can open its story for an answer');
  const two = answerBits(card('ready', { kind: 'local', url: null, unread_answers: 2 }));
  assert.equal(two.chip, '2 unread answers');
  assert.match(two.note!, /2 questions .* read them/);
});

test('the answer is still on the card in PR open: a chip and Open story', () => {
  const bits = answerBits(card('pr_open', { unread_answers: 1 }));
  assert.equal(bits.chip, '1 unread answer');
  assert.ok(bits.openable);
});

test('a card in Error still offers its story', () => {
  assert.ok(answerBits(card('error', {})).openable);
});

test('a local story waiting for review offers Open story in Ready only (a foreign PR card lands there); no other column does', () => {
  const local = { kind: 'local' as const, url: null };
  assert.ok(answerBits(card('ready', local)).openable, 'Ready');
  for (const column of ['done', 'working', 'checks', 'pr_open'] as const) {
    assert.ok(!answerBits(card(column, local)).openable, column);
  }
});

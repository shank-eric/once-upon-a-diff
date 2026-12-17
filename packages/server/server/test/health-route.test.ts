/*
 * GET /api/health, the handler called with a fake send and a fake board: board_problems is absent before the first build, carries the
 * column problems the build kept (invariant (c)) next to the ones it works out, and follows the board it last built.
 */
import '@once-upon-a-diff/test-kit/tmp-root';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { statusRoutes } from '../src/routes/status.ts';
import type { Call } from '../src/types.ts';

const handler = statusRoutes.find((entry) => entry.route === ROUTES.health)!.handle;
const home = mkdtempSync(path.join(os.tmpdir(), 'once-upon-health-route-'));

function ask(board: object | null, kept: Map<object, string[]>) {
  const sent: { status: number; body: { board_problems?: string[] } }[] = [];
  const call = {
    send: (status: number, body: { board_problems?: string[] }) => sent.push({ status, body }),
    app: {
      home,
      version: 'test',
      board: { lastBuilt: () => board, columnProblemsOf: (data: object) => kept.get(data) },
    },
  } as unknown as Call;
  handler(call);
  return sent[0]!.body.board_problems;
}

test('there is nothing to say before the first build', () => {
  assert.equal(ask(null, new Map()), undefined);
});

test('a column the build found wrong is reported, and stops when the next build is right', () => {
  const first = { lanes: [] };
  const line = 'bl_x is in backlog on backlog:bl_x, card status says checks';
  const kept = new Map([[first, [line]]]);
  assert.deepEqual(ask(first, kept), [line]);
  assert.deepEqual(ask(first, kept), [line]);
  const second = { lanes: [] };
  kept.set(second, []);
  assert.deepEqual(ask(second, kept), []);
});

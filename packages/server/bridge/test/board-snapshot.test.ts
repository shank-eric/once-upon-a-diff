import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The /api/board answer for four fixture worlds, kept as golden JSON. A refactor of the board must leave them
// byte-identical. After a change that should alter the board, review the diff and rewrite them with:
//   UPDATE_SNAPSHOTS=1 node --test test/board-snapshot.test.ts
// Every world is built twice, in-process and with the board's passes in its worker thread (the way production runs); both must match the goldens.
const golden = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/board-worlds/golden',
);
const {
  snapshots,
  twinOf,
  finish,
  scrubPids,
  storedCardsChangeNothing,
  keeperChangesNothing,
  compactionChangesNothing,
  storedCardColumns,
  boardInvariantProblems,
  finishedClaimReads,
} = await import('./fixtures/board-worlds/worlds.ts');
// the query makes a second copy of the module, built with the worker
const workerUrl = './fixtures/board-worlds/worlds.ts?worker';
const worker: typeof import('./fixtures/board-worlds/worlds.ts') = await import(workerUrl);
after(finish);
after(worker.finish);

const firstDifference = (got: string, want: string): string => {
  const gotLines = got.split('\n');
  const wantLines = want.split('\n');
  const found = gotLines.findIndex((line, index) => line !== wantLines[index]);
  const first = found === -1 ? gotLines.length : found;
  return `line ${first + 1}: got ${gotLines[first] ?? '<end>'}, want ${wantLines[first] ?? '<end>'}`;
};

const modes = [
  ['', snapshots],
  [' in the worker', worker.snapshots],
] as const;
const goldenFile = (name: string) => path.join(golden, `${twinOf[name] ?? name}.json`);
for (const [label, set] of modes) {
  for (const [name, text] of Object.entries(set)) {
    test(`board snapshot ${name}${label}`, () => {
      const file = goldenFile(name);
      if (process.env.UPDATE_SNAPSHOTS === '1') {
        if (label) {
          return;
        }
        const twin = twinOf[name];
        if (twin) {
          // a twin keeps no golden of its own, so UPDATE only checks it still equals its twin
          assert.equal(
            text,
            snapshots[twin],
            `${name} no longer equals ${twin}: drop it from twinOf in worlds.ts`,
          );
          return;
        }
        mkdirSync(golden, { recursive: true });
        writeFileSync(file, text);
        return;
      }
      const want = readFileSync(file, 'utf8');
      assert.ok(
        text === want,
        `${name}${label} differs from ${file}: ${firstDifference(text, want)}`,
      );
    });
  }
}

// The two column rules agree (the assessment's move 3, S part): over every world, each card with a stored id has the column on the
// board that `cardPhase` gives from its runs, or the pair is a row of ALLOWED_COLUMN_DISAGREEMENTS (board/src/columns/index.ts). The test names
// each world and card that differs without a row. Worlds 38-42 carry the shapes of fb53b7fa, 04d14dcb and fe65a5fd on work cards, and
// the two pairs only the board can give (ship/ready, back/pr_open): with the fix of any of those three reverted, or any row removed, it fails.
// A stored card's own backlog card takes its column from the phase, so it agrees by construction: the floor counts work cards only.
const WORK_CARD_FLOOR = 11;
for (const [label, set] of [
  ['', storedCardColumns],
  [' in the worker', worker.storedCardColumns],
] as const) {
  test(`a stored card's board column is its runs' column, or in the table${label}`, async () => {
    const pairs = await set();
    const work = pairs.filter((one) => !one.own);
    assert.ok(
      work.length >= WORK_CARD_FLOOR,
      `only ${work.length} stored cards on work cards were compared`,
    );
  });
  test(`the board invariants hold in every world${label}`, async () => {
    // each card once, a held card On hold, the board's column the record's (or a row of ALLOWED_COLUMN_DISAGREEMENTS), every open run shown
    assert.deepEqual(await (label ? worker.boardInvariantProblems : boardInvariantProblems)(), []);
  });
}

// A session a finished run's claim names a card for is listed on that card at the end of the build, so the board with it differs from the
// board without it only in its own row or card, in every world that has one (worlds 11 and 56 do).
const CLAIMING_SESSIONS_FLOOR = 10;
for (const [label, read] of [
  ['', finishedClaimReads],
  [' in the worker', worker.finishedClaimReads],
] as const) {
  test(`a session a finished run claims changes no card but its own row in every world${label}`, async () => {
    const { compared, problems } = await read();
    assert.ok(
      compared >= CLAIMING_SESSIONS_FLOOR,
      `only ${compared} claiming sessions were compared`,
    );
    assert.deepEqual(problems, []);
  });
}

// A bridge whose pid is 2026 (it happened: deploy 11/20) must not turn every `2026-...` timestamp into a pid token.
test('the pid scrub leaves dates alone when the pid is 2026', () => {
  const text = [
    '"pid": 2026,',
    '"session": "00002026-aaaa-bbbb-cccc-dddddddddddd",',
    '"name": "session-2026",',
    '"since": "2026-10-26T18:00:00Z",',
    '"until": "2025-12-2026"',
  ].join('\n');
  assert.equal(
    scrubPids(text, [4242, 2026]),
    [
      '"pid": <pid:1>,',
      '"session": "<PID:1>-aaaa-bbbb-cccc-dddddddddddd",',
      '"name": "session-<pid:1>",',
      '"since": "2026-10-26T18:00:00Z",',
      '"until": "2025-12-2026"',
    ].join('\n'),
  );
  for (const name of Object.keys(snapshots)) {
    const goldenText = readFileSync(goldenFile(name), 'utf8');
    assert.equal(
      scrubPids(goldenText, [2026]),
      goldenText,
      `${name}: a 2026 pid changed the golden`,
    );
  }
});

// ADR-29, branch A: a card stored for each source (what `agent start`, a session, a PR or a story writes) is read by nothing yet, so
// every world's board is the same with them in backlog.jsonl. A world whose runs name an `ic_` card keeps its implicit join.
test('stored cards of every source change no board', async () => {
  for (const [name, { before, after }] of Object.entries(await storedCardsChangeNothing())) {
    assert.equal(after, before, `${name}: the board changed when stored cards were added`);
  }
});

// ADR-29, branch B: the card keeper writes stored cards from what a build learned, and every world's board is the same with it on, built
// again (it writes nothing the second time). A started backlog card on a story's branch is in each world: it takes facts, not a change.
test('the card keeper changes no board, and writes nothing a second time', async () => {
  const worlds = Object.entries(await keeperChangesNothing());
  for (const [name, one] of worlds) {
    assert.equal(one.first, one.before, `${name}: the board changed when the keeper wrote`);
    assert.equal(one.second, one.before, `${name}: the board changed on the keeper's second build`);
    assert.equal(one.again, 0, `${name}: the keeper wrote again on an unchanged build`);
  }
  assert.ok(
    worlds.some(([, one]) => one.wrote > 0),
    'the keeper wrote a card in at least one world',
  );
});

// `once-upon compact` (core/src/orchestration/bridge/compact-logs.ts): every world's board is the same with its logs compacted. The report says
// whether a world had anything to compact; the gate means nothing if no world did.
test('compacting the logs changes no board', async () => {
  const worlds = Object.entries(await compactionChangesNothing());
  for (const [name, one] of worlds) {
    assert.equal(one.after, one.before, `${name}: the board changed when the logs were compacted`);
  }
  assert.ok(
    worlds.some(([, one]) => one.report.some((line) => line.startsWith('agents.jsonl'))),
    'agents.jsonl shrank in at least one world',
  );
});

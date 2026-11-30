import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_COMPACTION_MS,
  startDailyCompaction,
} from '../src/orchestration/bridge/daily-compaction.ts';
import { DAY_MS } from '@once-upon-a-diff/terms/retention';

const settle = async (calls: () => number) => {
  const before = calls();
  for (let i = 0; i < 200 && calls() === before; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await new Promise((resolve) => setImmediate(resolve));
};

const ok = { code: 0, stdout: 'agents.jsonl 1 MB -> 0.5 MB\n', stderr: '', timedOut: false };

test('spawns the compact command a few minutes after start, then every day, logs a failed child once, and stops', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const logs: string[] = [];
    let calls = 0;
    const spawn = async (home: string) => {
      assert.equal(home, '/nonexistent-home');
      calls += 1;
      return calls === 1 ? { ...ok, code: 1, stdout: '', stderr: 'boom' } : ok;
    };
    const stop = startDailyCompaction('/nonexistent-home', (line) => logs.push(line), { spawn });
    mock.timers.tick(FIRST_COMPACTION_MS - 1);
    assert.equal(calls, 0);
    mock.timers.tick(1);
    await settle(() => calls);
    assert.equal(calls, 1, logs.join());
    assert.deepEqual(logs, ['daily log compaction failed (exit 1): boom']);
    mock.timers.tick(DAY_MS);
    await settle(() => calls);
    assert.equal(calls, 2);
    assert.match(logs.join('\n'), /compacted logs: agents/);
    stop();
    mock.timers.tick(DAY_MS);
    assert.equal(calls, 2);
  } finally {
    mock.timers.reset();
  }
});

test('the timer stops before its first run when stopped early', () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      return ok;
    };
    startDailyCompaction('/x', () => {}, { spawn })();
    mock.timers.tick(FIRST_COMPACTION_MS + DAY_MS);
    assert.equal(calls, 0);
  } finally {
    mock.timers.reset();
  }
});

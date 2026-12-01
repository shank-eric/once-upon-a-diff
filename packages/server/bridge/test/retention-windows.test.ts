/*
 * The retention spans (terms/retention.ts) and the docs that quote them. Each window keeps the span the docs name, and a doc line
 * that quotes a window (docs/state-map.md, README) or the GitHub table (foundation's GITHUB_WINDOWS) says the same number: a value
 * changed on one side only fails here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BINDING_FRESH_MS, QUESTION_BACKLOG_MS } from '@once-upon-a-diff/terms/liveness';
import { NEW_PR_MS, STALE_MS } from '@once-upon-a-diff/terms/run-windows';
import { GONE_MS } from '@once-upon-a-diff/adapters/claude-sessions/statusline';
import { KEEP_MS as FINISHED_KEEP_MS } from '@once-upon-a-diff/adapters/stores/finished-agents';
import { KEEP_MS as ANSWERS_KEEP_MS } from '@once-upon-a-diff/adapters/stores/github-answers';
import { UNCONFIRMED_MS } from '@once-upon-a-diff/board/stages/cards';
import { MOVES_KEEP_MS } from '@once-upon-a-diff/board/board/constants';
import { BACKFILL_DAYS } from '@once-upon-a-diff/core/features/runs/backfill';
import { STORY_DAYS } from '@once-upon-a-diff/core/features/review/story-lists';
import { DEFAULT_ARCHIVE_DAYS } from '@once-upon-a-diff/core/orchestration/bridge/compact-logs';
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { UNREAD_DAYS } from '@once-upon-a-diff/state/queues/requests/conversation';
import { HISTORY_DAYS } from '@once-upon-a-diff/state/records/listeners/history';
import { APPROVED_DAYS } from '@once-upon-a-diff/stories/story-state';
import {
  DAY_MS,
  MONTH_DAYS,
  RUN_ARCHIVE_DAYS,
  CARD_ARCHIVE_DAYS,
  CURSOR_FILE_WINDOW_MS,
  DEPLOY_LOG_WINDOW_MS,
  LISTENER_FILE_WINDOW_MS,
  MONTH_MS,
  WEEK_DAYS,
  WEEK_MS,
} from '@once-upon-a-diff/terms/retention';
import { PARTIAL_UNDER_MS } from '@once-upon-a-diff/usage/report/index';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8');
const STATE_MAP = read('docs/state-map.md');
const README = read('README.md');

/** The one doc line that holds `quote`: a missing or doubled quote fails with the phrase named. */
function lineWith(doc: string, quote: string): string {
  const lines = doc.split('\n').filter((line) => line.includes(quote));
  assert.equal(lines.length, 1, `exactly one doc line holds "${quote}" (found ${lines.length})`);
  return lines[0]!;
}

test('the spans are a day, a week and 30 days', () => {
  assert.equal(DAY_MS, 24 * 3600 * 1000);
  assert.equal(WEEK_MS, 7 * DAY_MS);
  assert.equal(MONTH_MS, 30 * DAY_MS);
  assert.equal(WEEK_DAYS, 7);
  assert.equal(MONTH_DAYS, 30);
});

test('each window is the span the docs quote', () => {
  const weeks = [
    FINISHED_KEEP_MS,
    ANSWERS_KEEP_MS,
    PARTIAL_UNDER_MS,
    LISTENER_FILE_WINDOW_MS,
    CURSOR_FILE_WINDOW_MS,
    DEPLOY_LOG_WINDOW_MS,
  ];
  for (const millis of weeks) {
    assert.equal(millis, WEEK_MS);
  }
  for (const days of [
    APPROVED_DAYS,
    HISTORY_DAYS,
    UNREAD_DAYS,
    BACKFILL_DAYS,
    DEFAULT_ARCHIVE_DAYS,
    RUN_ARCHIVE_DAYS,
  ]) {
    assert.equal(days, WEEK_DAYS);
  }
  for (const days of [STORY_DAYS, CARD_ARCHIVE_DAYS]) {
    assert.equal(days, MONTH_DAYS);
  }
  assert.equal(MOVES_KEEP_MS, MONTH_MS);
  for (const millis of [GONE_MS, BINDING_FRESH_MS, QUESTION_BACKLOG_MS, STALE_MS, NEW_PR_MS]) {
    assert.equal(millis, DAY_MS);
  }
});

test('docs/state-map.md and the README quote those lengths', () => {
  const pruned = lineWith(STATE_MAP, 'Nothing is pruned except');
  assert.match(pruned, new RegExp(`listener history \\(${WEEK_DAYS} days\\)`));
  assert.match(pruned, new RegExp(`kept GitHub answers \\(${WEEK_DAYS} days\\)`));
  assert.match(pruned, new RegExp(`board's ${MONTH_DAYS}-day view of stories`));
  assert.match(pruned, /status line file \(a day old\)/);
  assert.match(pruned, /a listener file a week after its last beat/);
  assert.match(pruned, /a deploy log a week after it was written/);
  assert.match(
    lineWith(STATE_MAP, '| `listener-history.json` |'),
    new RegExp(`entries over ${HISTORY_DAYS} days dropped`),
  );
  assert.match(
    lineWith(STATE_MAP, '| `finished-agents.json` |'),
    /entries older than a week are dropped/,
  );
  assert.match(
    lineWith(STATE_MAP, '| `github-answers.json` |'),
    /entries over a week old are dropped/,
  );
  assert.match(
    lineWith(STATE_MAP, '| `statusline/<session id>.json` |'),
    /for a gone session once it is a day old/,
  );
  assert.equal(
    README.split('\n').filter((line) =>
      line.includes(`on the board for ${STORY_DAYS} days after they were built`),
    ).length,
    2,
  );
  assert.match(
    lineWith(README, 'the card drops off after'),
    new RegExp(`drops off after ${APPROVED_DAYS} days`),
  );
});

test('the remaining doc lines quote their windows', () => {
  assert.match(
    lineWith(STATE_MAP, 'the sweep appends `finish --state stopped --by sweep`'),
    /`running` or `fixing` run silent over 24 hours/,
  );
  assert.match(
    lineWith(STATE_MAP, '| `review.json` |'),
    new RegExp(`only while the story's head is that commit, for ${APPROVED_DAYS} days`),
  );
  assert.match(
    lineWith(STATE_MAP, '| `agent.json` |'),
    /ignored after a day or when its session has ended/,
  );
  assert.match(
    lineWith(README, 'a run that ended more than'),
    new RegExp(`ended more than ${DEFAULT_ARCHIVE_DAYS} days ago \\(\`--archive-days\`\\)`),
  );
  assert.match(
    lineWith(README, 'it also clears after'),
    new RegExp(`it also clears after ${APPROVED_DAYS} days`),
  );
  assert.match(
    lineWith(README, 'had one in the last'),
    new RegExp(`had one in the last ${HISTORY_DAYS} days`),
  );
  assert.match(lineWith(README, "A gone session's file is removed after"), /removed after a day\./);
  assert.match(
    lineWith(README, 'A waiting or review agent whose last event is more than'),
    /more than a day old is dropped from the board/,
  );
  assert.match(
    lineWith(README, 'unanswered questions of its scope asked in the last'),
    /asked in the last 24 hours/,
  );
});

test('docs/state-map.md quotes the GitHub windows', () => {
  const MINUTE = 60 * 1000;
  const answers = lineWith(STATE_MAP, '| `github-answers.json` |');
  assert.match(answers, new RegExp(`over ${UNCONFIRMED_MS / MINUTE} minutes old`));
  assert.match(
    answers,
    new RegExp(
      `${GITHUB_WINDOWS.watcherCache / MINUTE} min x 2\\^failures, up to ${GITHUB_WINDOWS.watcherMaxBackoff / MINUTE}`,
    ),
  );
  assert.match(
    lineWith(STATE_MAP, '| AutoReview: PR facts'),
    new RegExp(
      `${GITHUB_WINDOWS.watcherCache / MINUTE} min \\(rules ${GITHUB_WINDOWS.mergeRules / MINUTE} min\\)`,
    ),
  );
});

test('no source file writes a retention span as a bare number', () => {
  const bare = /24 ?\* ?(60 ?\* ?60|3600)|7 ?\* ?24|86_?400|864e5|\* 24 \*/;
  // Client code (packages/client, client-libs) holds no retention window (grepped: no day or week arithmetic), and its pages are .ts here, so the scan below covers it.
  // terms imports nothing (not even retention.ts): its two files with a day are pinned to DAY_MS above; the cookie is seconds.
  const allowed = [
    'packages/domain/terms/src/retention.ts',
    'packages/domain/terms/src/liveness.ts',
    'packages/domain/terms/src/run-windows.ts',
    'packages/server/server/src/session-cookie.ts',
  ];
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'test') {
          walk(rel);
        }
      } else if (entry.name.endsWith('.ts') && !allowed.includes(rel) && bare.test(read(rel))) {
        hits.push(rel);
      }
    }
  };
  for (const group of readdirSync(path.join(ROOT, 'packages'))) {
    for (const pkg of readdirSync(path.join(ROOT, 'packages', group))) {
      walk(`packages/${group}/${pkg}`);
    }
  }
  assert.deepEqual(hits, []);
});

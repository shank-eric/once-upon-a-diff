import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { registerRuns } from '@once-upon-a-diff/state/test/helpers';
import {
  checkoutOf,
  fullId,
  liveChild,
  localStory,
  registry,
} from '@once-upon-a-diff/state/test/board-fixtures';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { Board } from '../src/board/index.ts';
import { hookSource } from '../src/sessions/sources.ts';
import { fakeWatcher, prInfo } from './board-fixtures.ts';

/*
 * Dependabot #7170's shape on 12/2: a started card on someone else's open PR, every run done but its storyteller, left open
 * by a session that went away in a GUI restart, parked on the story review, and a local story waiting for you. The card is
 * Ready for your review, as `card status` says (phase row 1: a run parked on `review` is Ready). The session is modelled
 * with Claude Code's registry file and the status hook's file under `<home>/status/`, as the board reads them. A session
 * whose pid is gone is not listed, so it holds nothing; the one that held the card in Waiting is a session the restart left
 * running (its pid lives, so it is listed) whose last hook word was "waiting": its run is its link to the card. The board
 * builds whole because the column comes from the cards stage, the sessions stage and the phase rule together.
 */

const NOW = new Date('2026-12-02T22:00:00Z');
const BRANCH = 'rollup-removal';

type Session = 'none' | 'dead' | 'left behind';

/** A pid that no longer runs. */
async function deadPid(): Promise<number> {
  const child = spawn('true');
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid as number;
}

async function columnWith(
  label: string,
  parked: 'review' | 'waiting',
  session: Session,
  parkedAt = '2026-12-01T20:28:00Z',
) {
  const home = tmp(`parked-review-${label}`);
  const sessions = tmp(`parked-review-${label}-s`);
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  const live = session === 'left behind' ? liveChild() : null;
  const pid = live?.pid ?? (await deadPid());
  const sid = String(pid).padStart(8, '0');
  if (session !== 'none') {
    registry(
      sessions,
      pid,
      { cwd: checkoutOf('widgets', 'develop'), status: 'idle' },
      live?.procStart,
    );
    // the status hook's last word on that session: it was at a prompt, waiting on you
    writeJson(path.join(home, 'status', `${fullId(pid)}.json`), {
      session_id: fullId(pid),
      at: NOW.getTime() - 60000,
      state: 'waiting',
      detail: 'Claude is waiting for your input',
      event: 'Notification',
    });
  }
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Remove rollup', repo: 'acme/widgets' });
  store.start(item.id, { branch: BRANCH, repo: 'acme/widgets', by: 'build-rollup' });
  store.link(item.id, { pr: 7170, story: 'local-rollup' });
  store.skipCritic(item.id, true);
  const common = { kind: 'author', card: item.id, branch: BRANCH, repo: 'acme/widgets' } as const;
  registerRuns(
    home,
    {
      ...common,
      sid: '54736864',
      name: 'build-rollup',
      task: 'remove',
      started: '2026-12-02T20:00:00Z',
      now: { state: 'done', at: '2026-12-02T20:10:00Z', outcome: 'built' },
    },
    {
      ...common,
      kind: 'storyteller',
      sid,
      name: 'story-rollup-removal',
      task: 'tell',
      started: '2026-12-01T20:26:00Z',
      now: { state: parked, at: parkedAt },
    },
  );
  localStory(
    home,
    'local-rollup',
    checkoutOf('widgets', BRANCH),
    BRANCH,
    { built_at: '2026-12-02T20:35:00Z', head_oid: 'a'.repeat(40) },
    { 'review.json': { mark: { at: '2026-12-02T20:36:00Z', by: 'pr', head_oid: 'a'.repeat(40) } } },
  );
  const info = prInfo(7170, { branch: BRANCH, author: 'dependabot', mine: false });
  const { watcher } = fakeWatcher([info]);
  const board = new Board(home, new StoryStore({ home }), watcher, new Builds(home), {
    source: hookSource(home),
    now: () => NOW,
  });
  await board.snapshot();
  await new Promise((resolve) => setImmediate(resolve));
  const cards = (await board.snapshot()).lanes.flatMap((lane) => lane.cards);
  live?.stop();
  return cards
    .filter((card) => card.story?.id === 'local-rollup' || card.backlog?.id === item.id)
    .map((card) => `${card.kind}:${card.column}`);
}

const column = async (
  label: string,
  parked: 'review' | 'waiting',
  session: Session,
  parkedAt?: string,
) => columnWith(label, parked, session, parkedAt);

test('a story review parked on a storyteller whose session is gone, or never was: Ready for your review, as card status says', async () => {
  assert.deepEqual(await column('review-none', 'review', 'none'), ['work:ready']);
  assert.deepEqual(await column('review-dead', 'review', 'dead'), ['work:ready']);
});

test('a story review parked on a storyteller whose session was left behind, waiting at its prompt: Ready for your review, not Waiting', async () => {
  assert.deepEqual(await column('review-left', 'review', 'left behind'), ['work:ready']);
});

test('a storyteller’s question is Waiting while it is live, and holds nothing once its session is dead (silent a day)', async () => {
  const fresh = '2026-12-02T21:30:00Z';
  assert.deepEqual(await column('asked-live', 'waiting', 'none', fresh), ['work:waiting']);
  assert.deepEqual(await column('asked-dead', 'waiting', 'dead'), ['work:ready']);
});

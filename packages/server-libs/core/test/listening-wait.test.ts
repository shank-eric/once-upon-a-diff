import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isLockRace, waitSeam } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { CLAUDE_DIR } from '@once-upon-a-diff/test-kit/env';

// a test run inside a Claude session must not wait as that session
delete process.env.CLAUDE_CODE_SESSION_ID;
import { fakeClock } from '@once-upon-a-diff/test-kit/wait';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { githubStory } from '@once-upon-a-diff/test-kit/stories';
import { wasStopped } from '@once-upon-a-diff/state/records/listeners/listeners';
import { forgetSessions } from '@once-upon-a-diff/state/records/listeners/binding';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import {
  markQuestions,
  noteHanded,
  readHanded,
} from '@once-upon-a-diff/state/queues/requests/conversation';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { approveStory } from '../src/features/review/approve.ts';
import { Listening } from '../src/features/listeners/service.ts';
import { pollMsOf } from '../src/features/listeners/wait/index.ts';
import { handOverLines, stoppedEvent, stoppedLines } from '../src/features/listeners/hand-over.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

// `wait` as the service returns it, with no process to run: what it took, or why it stopped. The text a session reads
// (byte for byte, through the CLI) is pinned by packages/server/bridge/test/wait-golden.test.ts.

const STORY = 'acme-widgets-7';

test('wait returns the question it was handed, with the lines a session acts on', async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  inbox.setCursor('repo-acme-widgets', 0);
  inbox.append({
    type: 'question',
    id: 'q_a',
    story: STORY,
    repo: 'acme/widgets',
    step: 1,
    text: 'Why?',
  });
  const outcome = await new Listening(home).wait({ repo: 'acme/widgets', cwd: home });
  assert.equal(outcome.kind, 'handed');
  if (outcome.kind !== 'handed') {
    return;
  }
  assert.equal(outcome.items.length, 1);
  assert.equal(outcome.items[0].entry.id, 'q_a');
  assert.equal(outcome.items[0].relay, undefined);
  assert.deepEqual(outcome.items[0].lines, handOverLines(outcome.items[0].entry));
  assert.match(outcome.items[0].lines.join('\n'), /Answer with: once-upon answer --question q_a/);
});

/** A question in the repo's inbox, `hoursAgo` old. */
const ask = (inbox: Inbox, id: string, hoursAgo = 0) =>
  inbox.append({
    type: 'question',
    id,
    story: STORY,
    repo: 'acme/widgets',
    step: 1,
    text: 'Why?',
    at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(),
  });

test("a question asked before a new consumer's first wait is handed over then, once", async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  ask(inbox, 'q_early');
  const service = new Listening(home);
  const first = await service.wait({ repo: 'acme/widgets', timeout: '1', cwd: home });
  assert.equal(first.kind, 'handed');
  assert.deepEqual(first.kind === 'handed' ? first.items.map((item) => item.entry.id) : [], [
    'q_early',
  ]);
  assert.deepEqual(await service.wait({ repo: 'acme/widgets', timeout: '1', cwd: home }), {
    kind: 'timeout',
  });
});

test('a first wait hands over only the unanswered, undismissed, unhanded, day-fresh questions, oldest first', async () => {
  const home = tmp('home');
  githubStory(path.join(home, STORY));
  indexStory(home, STORY, path.join(home, STORY));
  const inbox = new Inbox(home);
  ask(inbox, 'q_old', 25);
  ask(inbox, 'q_answered', 3);
  inbox.append({ type: 'answer', question: 'q_answered', text: 'Because.' });
  ask(inbox, 'q_dismissed', 2);
  markQuestions(home, STORY, 'dismiss', ['q_dismissed']);
  ask(inbox, 'q_elsewhere', 2);
  noteHanded(home, ['q_elsewhere'], 'someone-else');
  ask(inbox, 'q_b', 1);
  ask(inbox, 'q_a', 5);
  const outcome = await new Listening(home).wait({ repo: 'acme/widgets', timeout: '1', cwd: home });
  assert.equal(outcome.kind, 'handed');
  assert.deepEqual(outcome.kind === 'handed' ? outcome.items.map((item) => item.entry.id) : [], [
    'q_a',
    'q_b',
  ]);
});

test("a question of another repo or story isn't handed to a new consumer's first wait", async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  inbox.append({
    type: 'question',
    id: 'q_other',
    story: 'acme-other-1',
    repo: 'acme/other',
    text: 'Hm?',
  });
  assert.deepEqual(
    await new Listening(home).wait({ repo: 'acme/widgets', timeout: '1', cwd: home }),
    { kind: 'timeout' },
  );
});

test('wait returns a timeout when nothing arrives, and a story wait stays past the old idle window until approved', async () => {
  const home = tmp('home');
  // the old no-page window (a second here): a story wait now ignores it, and a repo wait is not the story's
  writeJson(path.join(home, 'config.json'), { story_listener_idle_minutes: 1 / 60 });
  const head = 'b'.repeat(40);
  githubStory(path.join(home, STORY), { meta: { head_oid: head } });
  indexStory(home, STORY, path.join(home, STORY));
  const service = new Listening(home);
  assert.deepEqual(await service.wait({ repo: 'acme/widgets', timeout: '1', cwd: home }), {
    kind: 'timeout',
  });
  // nothing shows the story, and the wait is still there 2.5 s on (past that window), then ends on the approval
  const waiting = service.wait({ story: STORY, cwd: home, pollSeconds: 0.05 });
  let ended = false;
  void waiting.then(() => {
    ended = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(ended, false, 'a story wait with no page showing it is still waiting');
  approveStory(new StoryStore({ home }), new Inbox(home), {
    id: STORY,
    ref: { story: STORY, kind: 'github', title: undefined, repo: 'acme/widgets' },
    branch: 'ou-cache',
    checkout: '/work/widgets-worktrees/ou-cache',
    base: 'main',
    headOid: head,
    baseOid: null,
  });
  const outcome = await waiting;
  assert.equal(outcome.kind, 'handed');
});

test('a story wait stops, with its reason, when the story is deleted', async () => {
  const home = tmp('home');
  githubStory(path.join(home, STORY));
  indexStory(home, STORY, path.join(home, STORY));
  const waiting = new Listening(home).wait({ story: STORY, cwd: home, pollSeconds: 0.05 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  rmSync(path.join(home, STORY), { recursive: true });
  assert.deepEqual(await waiting, {
    kind: 'stopped',
    scope: { story: STORY },
    reason: 'the story is no longer there',
  });
});

test('a story wait stops once an approval that counts is on its story, and hands over an approval made while it waits', async () => {
  const home = tmp('home');
  const head = 'b'.repeat(40);
  githubStory(path.join(home, STORY), { meta: { head_oid: head } });
  indexStory(home, STORY, path.join(home, STORY));
  const stories = new StoryStore({ home });
  const inbox = new Inbox(home);
  const service = new Listening(home);
  // Approve writes the record, then the line: a wait that looks in between hands the line over, it doesn't stop
  const waiting = service.wait({ story: STORY, cwd: home, pollSeconds: 0.05 });
  await new Promise((resolve) => setTimeout(resolve, 300));
  approveStory(stories, inbox, {
    id: STORY,
    ref: { story: STORY, kind: 'github', title: undefined, repo: 'acme/widgets' },
    branch: 'ou-cache',
    checkout: '/work/widgets-worktrees/ou-cache',
    base: 'main',
    headOid: head,
    baseOid: null,
  });
  assert.equal((await waiting).kind, 'handed');
  // a wait started on the approved story (the listen skill's step 4, were it to restart one) ends at once
  assert.deepEqual(await service.wait({ story: STORY, cwd: home, pollSeconds: 0.05 }), {
    kind: 'stopped',
    scope: { story: STORY },
    reason: 'the story is approved',
  });
});

test('--keep and --no-auto-stop keep a story wait going after its story is deleted', async () => {
  for (const flags of [{ keep: true }, { noAutoStop: true }]) {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    indexStory(home, STORY, path.join(home, STORY));
    const waiting = new Listening(home).wait({
      story: STORY,
      cwd: home,
      pollSeconds: 0.05,
      timeout: '1',
      ...flags,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    rmSync(path.join(home, STORY), { recursive: true });
    assert.deepEqual(await waiting, { kind: 'timeout' });
  }
});

test('wait refuses a repo that is not owner/name before it beats', async () => {
  const home = tmp('home');
  await assert.rejects(
    new Listening(home).wait({ repo: 'nonsense', cwd: home }),
    /usage: once-upon wait --repo owner\/name/,
  );
});

test('the stop notice, in words and as the --json event', () => {
  assert.deepEqual(stoppedLines({ repo: 'a/b' }, 'because'), [
    'Stopped listening for a/b: because.',
    "Don't start this wait again. Start listening (the panel, the PR pages or the board) starts a repo listener again.",
  ]);
  assert.equal(stoppedLines({ story: 's-1' }, 'because')[0], 'Stopped listening for s-1: because.');
  // no catch-up or restart steps: a story that is no longer in review has nothing to catch up on
  assert.equal(stoppedLines({ story: 's-1' }, 'because').length, 2);
  assert.doesNotMatch(
    stoppedLines({ story: 's-1' }, 'because').join('\n'),
    /--timeout 1|Start listening/,
  );
  assert.deepEqual(stoppedEvent({ story: 's-1' }, 'because', new Date(0)), {
    type: 'listen_stopped',
    story: 's-1',
    reason: 'because',
    at: '1970-01-01T00:00:00.000Z',
  });
});

test('a poll of a finite number from 10 ms to an hour is kept, anything else is the 2 s default', () => {
  assert.equal(pollMsOf(0.2), 200);
  assert.equal(pollMsOf(2), 2000);
  assert.equal(pollMsOf(3600), 3_600_000);
  for (const bad of [
    undefined,
    NaN,
    0,
    -1,
    Infinity,
    -Infinity,
    0.0001,
    0.009,
    3601,
    2147484,
    1e12,
  ]) {
    assert.equal(pollMsOf(bad), 2000, String(bad));
  }
});

test('a wait keeps waiting through an inbox lock held past the limit, and hands the row once it frees', async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  inbox.setCursor('repo-acme-widgets', 0);
  const lock = `${inbox.file}.lock`;
  mkdirSync(lock);
  const was = waitSeam.limitMs;
  waitSeam.limitMs = 50;
  try {
    const waiting = new Listening(home).wait({ repo: 'acme/widgets', cwd: home });
    await new Promise((resolve) => setTimeout(resolve, 300)); // several limits: each look threw
    rmSync(lock, { recursive: true });
    ask(inbox, 'q_late');
    const outcome = await waiting;
    assert.equal(outcome.kind, 'handed');
    assert.equal(outcome.kind === 'handed' && outcome.items[0].entry.id, 'q_late');
  } finally {
    waitSeam.limitMs = was;
  }
});

test('a lock released between the check and the stat is a lock race, as is a wait that ran out', () => {
  const gone = Object.assign(new Error("ENOENT: stat 'inbox.jsonl.lock'"), {
    code: 'ENOENT',
    path: '/h/inbox.jsonl.lock',
  });
  assert.equal(isLockRace(gone), true);
  assert.equal(
    isLockRace(Object.assign(new Error('x'), { code: 'ENOENT', path: '/h/other' })),
    false,
  );
  assert.equal(isLockRace(new Error('boom')), false);
});

test('a lock race while a wait hands a question over keeps it waiting, and the question is handed once the lock frees', async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  inbox.setCursor('repo-acme-widgets', 0);
  const lock = path.join(home, 'handed.json.lock');
  mkdirSync(lock);
  const was = waitSeam.limitMs;
  waitSeam.limitMs = 50;
  try {
    let ended = false;
    const waiting = new Listening(home)
      .wait({ repo: 'acme/widgets', cwd: home })
      .finally(() => (ended = true));
    ask(inbox, 'q_race');
    await new Promise((resolve) => setTimeout(resolve, 400)); // the hand-off lost the lock several times
    assert.equal(ended, false);
    rmSync(lock, { recursive: true });
    const outcome = await waiting;
    assert.equal(outcome.kind, 'handed');
    assert.equal(outcome.kind === 'handed' && outcome.items[0].entry.id, 'q_race');
    assert.equal(readHanded(home).q_race?.consumer, 'repo-acme-widgets');
  } finally {
    waitSeam.limitMs = was;
  }
});

test('a wait whose deadline passes during inbox lock races still ends on time', async () => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  inbox.setCursor('repo-acme-widgets', 0);
  mkdirSync(`${inbox.file}.lock`);
  const was = waitSeam.limitMs;
  waitSeam.limitMs = 50;
  try {
    const started = Date.now();
    const outcome = await new Listening(home).wait({
      repo: 'acme/widgets',
      timeout: '1',
      cwd: home,
    });
    assert.equal(outcome.kind, 'timeout');
    assert.ok(Date.now() - started < 3000);
  } finally {
    waitSeam.limitMs = was;
  }
});

/** A Claude process stand-in: registered under the session id with the given pid; returns the entry's file. */
function registerSession(
  session: string,
  pid = process.pid,
  extra: Record<string, unknown> = {},
): string {
  forgetSessions();
  const dir = path.join(CLAUDE_DIR, 'sessions');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${pid}.json`);
  writeJson(file, { pid, sessionId: session, status: 'idle', ...extra });
  return file;
}

test('a wait whose Claude process ended stops with that reason and logs it, --keep or not', async () => {
  for (const flags of [{ repo: 'acme/widgets' }, { story: STORY, keep: true }, {}]) {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    indexStory(home, STORY, path.join(home, STORY));
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    registerSession('sess-gone', child.pid);
    process.env.CLAUDE_CODE_SESSION_ID = 'sess-gone';
    const waiting = new Listening(home).wait({
      ...flags,
      cwd: home,
      pollSeconds: 0.05,
      sessionFromPid: child.pid,
    });
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    const outcome = await waiting;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    assert.equal(outcome.kind, 'stopped');
    assert.equal(outcome.kind === 'stopped' ? outcome.reason : '', 'its Claude session ended');
    assert.match(
      readFileSync(path.join(home, 'listeners.log'), 'utf8'),
      /its Claude session ended/,
    );
    if (outcome.kind === 'stopped') {
      assert.deepEqual(outcome.scope, { session: 'sess-gone' });
      assert.doesNotMatch(
        stoppedLines(outcome.scope, outcome.reason).join('\n'),
        /no longer in review/,
      );
      assert.equal('story' in stoppedEvent(outcome.scope, outcome.reason), false);
    }
    assert.equal(wasStopped(home, `story-${STORY}`), false);
  }
});

test('a wait keeps waiting when the entry is rewritten under another id, torn, or absent', async () => {
  const rewrites: Record<string, (file: string) => void> = {
    '/clear: the id changes, the pid lives': (file) =>
      writeJson(file, { pid: process.pid, sessionId: 'sess-new', status: 'idle' }),
    'a torn read': (file) => writeFileSync(file, '{"pid":'),
    'no entry file': (file) => rmSync(file),
  };
  for (const rewrite of Object.values(rewrites)) {
    const home = tmp('home');
    const file = registerSession('sess-live');
    process.env.CLAUDE_CODE_SESSION_ID = 'sess-live';
    const waiting = new Listening(home).wait({
      repo: 'acme/widgets',
      cwd: home,
      pollSeconds: 0.05,
      timeout: '1',
      sessionFromPid: process.pid,
    });
    rewrite(file);
    forgetSessions();
    const outcome = await waiting;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    assert.deepEqual(outcome, { kind: 'timeout' });
  }
});

test('a wait with no session, or with no registry entry among its ancestors, keeps waiting', async () => {
  for (const session of ['sess-unknown', undefined]) {
    const home = tmp('home');
    registerSession('sess-other', 999999);
    if (session) {
      process.env.CLAUDE_CODE_SESSION_ID = session;
    }
    const outcome = await new Listening(home).wait({
      repo: 'acme/widgets',
      cwd: home,
      pollSeconds: 0.05,
      timeout: '1',
      sessionFromPid: process.pid,
    });
    delete process.env.CLAUDE_CODE_SESSION_ID;
    assert.deepEqual(outcome, { kind: 'timeout' });
  }
});

const HOUR_MS = 60 * 60000;

/** A wait on a registered session with a 60 s idle window, ending by --timeout 1 unless the idle stop comes first. */
async function waitOnSession(extra: Record<string, unknown>, rewrite?: (file: string) => void) {
  const home = tmp('home');
  const file = registerSession('sess-idle', process.pid, extra);
  process.env.CLAUDE_CODE_SESSION_ID = 'sess-idle';
  const waiting = new Listening(home).wait({
    story: STORY,
    keep: true,
    cwd: home,
    pollSeconds: 0.05,
    timeout: '1',
    sessionIdleMs: 60000,
    sessionFromPid: process.pid,
  });
  rewrite?.(file);
  const outcome = await waiting;
  delete process.env.CLAUDE_CODE_SESSION_ID;
  return { outcome, home };
}

test('a wait stops, and logs it, once its session sat idle for the window', async () => {
  const { outcome, home } = await waitOnSession({ statusUpdatedAt: Date.now() - 120000 });
  assert.equal(outcome.kind, 'stopped');
  assert.equal(
    outcome.kind === 'stopped' ? outcome.reason : '',
    'its Claude session was idle for 1 minute',
  );
  assert.deepEqual(outcome.kind === 'stopped' ? outcome.scope : null, { session: 'sess-idle' });
  assert.match(readFileSync(path.join(home, 'listeners.log'), 'utf8'), /session was idle for/);
  assert.equal(wasStopped(home, `story-${STORY}`), false);
});

test('a wait stops once its session sat in "shell" or "idle" for the window', async () => {
  for (const status of ['shell', 'idle']) {
    const { outcome } = await waitOnSession({ status, statusUpdatedAt: Date.now() - 2 * HOUR_MS });
    assert.equal(outcome.kind, 'stopped');
    assert.equal(
      outcome.kind === 'stopped' ? outcome.reason : '',
      'its Claude session was idle for 1 minute',
    );
  }
});

test('a wait keeps waiting while the session is young, busy, waiting on a prompt, torn, or cleared', async () => {
  const old = Date.now() - 2 * HOUR_MS;
  const cases: [Record<string, unknown>, ((file: string) => void) | undefined][] = [
    [{ statusUpdatedAt: Date.now() }, undefined],
    [{ status: 'busy', statusUpdatedAt: old }, undefined],
    [{ status: 'waiting', statusUpdatedAt: old }, undefined],
    [{}, undefined],
    [{ statusUpdatedAt: old }, (file) => writeFileSync(file, '{"pid":')],
    [
      { statusUpdatedAt: old },
      (file) =>
        writeJson(file, {
          pid: process.pid,
          sessionId: 'sess-new',
          status: 'idle',
          statusUpdatedAt: Date.now(),
        }),
    ],
  ];
  for (const [extra, rewrite] of cases) {
    const { outcome } = await waitOnSession(extra, rewrite);
    assert.deepEqual(outcome, { kind: 'timeout' });
  }
});

test('an idle wait over a large inbox looks at the stories and the cursor once per several polls, not every poll', async (ctx) => {
  const home = tmp('home');
  const inbox = new Inbox(home);
  for (let index = 0; index < 3000; index += 1) {
    inbox.append({
      type: 'question',
      id: `q_${index}`,
      story: STORY,
      repo: 'other/repo',
      step: 1,
      text: 'x'.repeat(100),
    });
  }
  const clock = fakeClock(ctx, Date.parse('2026-01-01T00:00:00Z'));
  const lists = mock.method(StoryStore.prototype, 'list');
  const cursors = mock.method(Inbox.prototype, 'setCursor');
  const reads = mock.method(Inbox.prototype, 'readFrom');
  const idle = new Listening(home).wait({
    repo: 'acme/widgets',
    cwd: home,
    pollSeconds: 2,
    timeout: '61',
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  for (let second = 0; second < 62; second += 2) {
    await flush();
    clock.tick(2000);
  }
  await flush();
  const outcome = await idle;
  assert.deepEqual(outcome, { kind: 'timeout' });
  // 31 polls: the first pass reads the whole inbox for the new reader and looks at the stories; after that a pass is due once per 30 s
  assert.ok(lists.mock.callCount() <= 4, `stories listed ${lists.mock.callCount()} times`);
  assert.ok(cursors.mock.callCount() <= 8, `cursor written ${cursors.mock.callCount()} times`);
  assert.ok(reads.mock.callCount() <= 16, `inbox read ${reads.mock.callCount()} times`);
});

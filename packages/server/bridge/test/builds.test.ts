import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  tmp,
  githubStory,
  startBridge,
  runCli,
  type BuildAnswer,
  type StatusMany,
  type TestBridge,
} from './helpers.ts';
import type { Printable } from '@once-upon-a-diff/cli/output';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { beat } from '@once-upon-a-diff/state/records/listeners/listeners';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';

/** acme/widgets#7's line from status-many, as a PR page asks for it. */
const prStatus = async (bridge: TestBridge) =>
  (
    await bridge.call<StatusMany>('POST', '/api/stories/status-many', {
      prs: [{ repo: 'acme/widgets', number: 7 }],
    })
  ).body.results[0];

describe('build requests', () => {
  let bridge: TestBridge;
  let home: string;
  before(async () => {
    home = tmp('home');
    bridge = await startBridge({ home });
  });
  after(() => bridge.close());

  test('a PR with no story is "none", then "queued" once asked, with one request however often it is asked', async () => {
    assert.equal((await prStatus(bridge)).state, 'none');
    const response = await bridge.call<BuildAnswer>('POST', '/api/builds', {
      repo: 'acme/widgets',
      number: 7,
      url: 'https://evil.example/x',
      requested_at: '2026-10-20T21:40:00Z',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.state, 'queued', 'no session has claimed it yet');
    assert.equal(
      response.body.request.url,
      'https://github.com/acme/widgets/pull/7',
      'the URL is rebuilt from repo and number',
    );
    assert.equal(response.body.request.requested_at, '2026-10-20T21:40:00.000Z');
    const again = await bridge.call<BuildAnswer>('POST', '/api/builds', {
      repo: 'acme/widgets',
      number: 7,
    });
    assert.equal(again.body.request.id, response.body.request.id);
    const status = await prStatus(bridge);
    assert.equal(status.state, 'queued');
    assert.equal(status.request!.requested_at, '2026-10-20T21:40:00.000Z');
    assert.ok(!existsSync(path.join(home, 'inbox.jsonl')), 'builds.json is the one record');
    assert.deepEqual(
      new Builds(home).pending().map((build) => build.id),
      [response.body.request.id],
    );
  });

  test('turns "ready" when the story turns up, and marks the request done', async () => {
    githubStory(path.join(home, 'acme-widgets-7'));
    // status-many keeps its story list for 5s, so look with a fresh bridge
    await bridge.close();
    bridge = await startBridge({ home });
    const status = await prStatus(bridge);
    assert.equal(status.state, 'ready');
    assert.equal(status.story, 'acme-widgets-7');
    assert.equal(new Builds(home).get('acme/widgets', 7)!.status, 'done');
    assert.equal(new Builds(home).pending().length, 0);
    assert.equal(new Builds(home).get('acme/widgets', 7)!.story, 'acme-widgets-7');
  });

  test('refuses a bad repo or number', async () => {
    assert.equal(
      (
        await bridge.call<BuildAnswer>('POST', '/api/builds', {
          repo: 'acme/widgets; rm -rf /',
          number: 7,
        })
      ).status,
      400,
    );
    assert.equal(
      (await bridge.call<BuildAnswer>('POST', '/api/builds', { repo: 'acme/widgets', number: 'x' }))
        .status,
      400,
    );
    assert.equal(
      (await bridge.call<BuildAnswer>('POST', '/api/builds', { repo: '../../etc', number: 1 }))
        .status,
      400,
    );
  });
});

test('done by id or by repo#number; failed requests show as failed', () => {
  const home = tmp('home');
  const builds = new Builds(home);
  const one = builds.request({ repo: 'acme/a', number: 1 });
  builds.request({ repo: 'acme/b', number: 2 });
  assert.equal(builds.done(one.id)!.status, 'done');
  assert.equal(builds.done('ACME/b#2', { failed: true, note: 'no checkout' })!.status, 'failed');
  assert.equal(builds.pending().length, 0);
  assert.equal(builds.done('nope'), null);
});

test('publishing the story finishes its request, and an update only once the head moved', async () => {
  const home = tmp('home');
  const src = tmp('scratch');
  githubStory(src);
  const builds = new Builds(home);
  const request = builds.request({ repo: 'acme/widgets', number: 7 });
  const published = await runCli(home, ['publish', '--dir', src]);
  assert.equal(published.code, 0, published.stderr);
  assert.equal(builds.get('acme/widgets', 7)!.status, 'done');
  assert.equal(builds.get('acme/widgets', 7)!.id, request.id);

  const sha = 'c'.repeat(40);
  const update = builds.request({ repo: 'acme/widgets', number: 7, mode: 'update', base_sha: sha });
  const prJson = path.join(src, 'pr.json');
  writeFileSync(
    prJson,
    JSON.stringify({ ...JSON.parse(readFileSync(prJson, 'utf8')), headRefOid: sha }),
  );
  await runCli(home, ['publish', '--dir', src]);
  assert.equal(builds.get('acme/widgets', 7)!.status, 'pending', 'still told from the old head');
  writeFileSync(
    prJson,
    JSON.stringify({ ...JSON.parse(readFileSync(prJson, 'utf8')), headRefOid: 'd'.repeat(40) }),
  );
  await runCli(home, ['publish', '--dir', src]);
  assert.equal(builds.get('acme/widgets', 7)!.status, 'done');
  assert.equal(builds.get('acme/widgets', 7)!.id, update.id);
});

test('status-many settles a pending build once its story turns up', async () => {
  const home = tmp('home');
  const builds = new Builds(home);
  const request = builds.request({ repo: 'acme/widgets', number: 7 });
  githubStory(path.join(home, 'acme-widgets-7'));
  const bridge = await startBridge({ home });
  try {
    const response = await bridge.call<StatusMany>('POST', '/api/stories/status-many', {
      prs: [{ repo: 'acme/widgets', number: 7 }],
    });
    assert.equal(response.body.results[0].state, 'ready');
    assert.equal(response.body.results[0].updating, false);
    const settled = new Builds(home).get('acme/widgets', 7)!;
    assert.equal(settled.id, request.id);
    assert.equal(settled.status, 'done');
    assert.equal(settled.story, 'acme-widgets-7');
  } finally {
    await bridge.close();
  }
});

test('a queued PR turns ready only for a story folder stories.json names', async () => {
  const home = tmp('home');
  new Builds(home).request({ repo: 'acme/widgets', number: 7 });
  const bridge = await startBridge({ home });
  const dir = path.join(home, 'acme-widgets-7');
  try {
    githubStory(dir);
    assert.equal((await prStatus(bridge)).state, 'queued', 'a folder the index does not name');
    indexStory(home, 'acme-widgets-7', dir);
    await waitFor(async () => (await prStatus(bridge)).state === 'ready', {
      label: 'the indexed story to turn the queued PR ready',
    });
  } finally {
    await bridge.close();
  }
});

test('status-many finishes a request only as it is now, not as its cached copy was', async () => {
  const home = tmp('home');
  const head = 'a'.repeat(40);
  const dir = path.join(home, 'acme-widgets-7');
  githubStory(dir, { meta: { head_oid: head } });
  const builds = new Builds(home);
  const update = builds.request({
    repo: 'acme/widgets',
    number: 7,
    mode: 'update',
    base_sha: head,
  });
  const bridge = await startBridge({ home });
  try {
    // the first call caches the update, told from the story's head, so not finished yet
    await prStatus(bridge);
    assert.equal(new Builds(home).get('acme/widgets', 7)!.status, 'pending');
    // then the story's head moves, and a Rebuild replaces the queued update under the same key and id
    const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({ ...meta, head_oid: 'b'.repeat(40) }),
    );
    const rebuild = builds.requestRebuild({
      story: 'acme-widgets-7',
      meta: { ...meta, head_oid: 'b'.repeat(40) },
      mode: 'rebuild',
      chapters: 2,
    });
    assert.equal(rebuild.id, update.id);
    // within the cache's 5 s the cached update looks finished by the new head, but the rebuild isn't published yet
    await prStatus(bridge);
    const now = new Builds(home).get('acme/widgets', 7)!;
    assert.equal(now.mode, 'rebuild');
    assert.equal(now.status, 'pending', 'a rebuild is finished only by publishing the story again');
  } finally {
    await bridge.close();
  }
});

test('PR lists get ready / queued / building / none for many PRs in one call, and who is listening per repo', async () => {
  const home = tmp('home');
  githubStory(path.join(home, 'acme-widgets-7'));
  const bridge = await startBridge({ home });
  try {
    await bridge.call<BuildAnswer>('POST', '/api/builds', { repo: 'acme/gadgets', number: 3 });
    const five = (
      await bridge.call<BuildAnswer>('POST', '/api/builds', { repo: 'acme/gadgets', number: 5 })
    ).body.request;
    new Builds(home).claim(five.id, 'repo-acme-gadgets');
    const prs = [
      { repo: 'ACME/widgets', number: 7 },
      { repo: 'acme/gadgets', number: 3 },
      { repo: 'acme/gadgets', number: 4 },
      { repo: 'acme/gadgets', number: 5 },
    ];
    const response = await bridge.call<StatusMany>('POST', '/api/stories/status-many', { prs });
    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.results.map((result) => result.state),
      ['ready', 'queued', 'none', 'building'],
    );
    assert.deepEqual(
      Object.keys(response.body.listening),
      ['ACME/widgets', 'acme/gadgets'],
      'one listening check per repo',
    );
    assert.equal(response.body.listening['acme/gadgets'].ok, false);
    assert.equal(response.body.listening['acme/gadgets'].prompt, '/once-upon-listen acme/gadgets');
    beat(home, 'repo-acme-gadgets', 'waiting', { repo: 'acme/gadgets' });
    const listening = (await bridge.call<StatusMany>('POST', '/api/stories/status-many', { prs }))
      .body.listening;
    assert.equal(listening['acme/gadgets'].ok, true);
    assert.equal(listening['ACME/widgets'].ok, false, "a gadgets listener doesn't cover widgets");
    assert.equal(response.body.results[0].story, 'acme-widgets-7');
    assert.equal(
      (await bridge.call<StatusMany>('POST', '/api/stories/status-many', { prs: 'nope' })).body
        .results.length,
      0,
    );
  } finally {
    await bridge.close();
  }
});

describe('once-upon wait hands over build requests, queued until claimed', () => {
  const wait = async (home: string, ...args: string[]) => {
    const result = await runCli(home, ['wait', '--timeout', '1', '--json', ...args]);
    return {
      code: result.code,
      entries: result.stdout.trim()
        ? result.stdout
            .trim()
            .split('\n')
            .map(JSON.parse as (line: string) => Printable)
        : [],
    };
  };

  test('hands over requests asked before it started, once, claiming each so it shows Building', async () => {
    const home = tmp('home');
    const builds = new Builds(home);
    const widgetsOne = builds.request({ repo: 'acme/widgets', number: 1 });
    const widgetsTwo = builds.request({ repo: 'acme/widgets', number: 2 });
    const gadgets = builds.request({ repo: 'acme/gadgets', number: 3 });
    builds.done(widgetsTwo.id);
    assert.equal(builds.stateOf(builds.get('acme/widgets', 1)), 'queued');

    const first = await wait(home, '--consumer', 'fresh');
    assert.equal(first.code, 0);
    assert.deepEqual(
      first.entries.map((e) => e.id),
      [widgetsOne.id, gadgets.id],
      'pending ones, oldest first; the done one is skipped',
    );
    assert.equal(
      builds.stateOf(builds.get('acme/widgets', 1)),
      'building',
      'handed over = claimed',
    );
    assert.equal(builds.get('acme/widgets', 1)!.claimed_by, 'fresh');

    assert.equal((await wait(home, '--consumer', 'fresh')).code, 2, 'nothing new: it times out');
    assert.equal(
      (await wait(home, '--consumer', 'another')).code,
      2,
      'a claimed request is not handed to a second listener',
    );

    const e = builds.request({ repo: 'acme/widgets', number: 9 });
    assert.deepEqual(
      (await wait(home, '--consumer', 'fresh')).entries.map((entry) => entry.id),
      [e.id],
    );
  });

  test('a claim with no refresh goes back to queued and is handed out again; builds --start refreshes it', async () => {
    const home = tmp('home');
    const builds = new Builds(home);
    const request = builds.request({ repo: 'acme/widgets', number: 1 });
    await wait(home, '--consumer', 'one');
    const all = builds.all();
    const key = Object.keys(all)[0];
    all[key].claimed_at = new Date(Date.now() - SESSION_QUIET_MS - 1000).toISOString();
    builds.save(all);
    assert.equal(
      builds.stateOf(builds.get('acme/widgets', 1)),
      'queued',
      'stale Building is Queued again',
    );
    assert.deepEqual(
      (await wait(home, '--consumer', 'two')).entries.map((entry) => entry.id),
      [request.id],
    );

    const started = await runCli(home, ['builds', '--start', request.id]);
    assert.equal(started.code, 0);
    assert.match(started.stdout, /building/);
    assert.equal(builds.stateOf(builds.get('acme/widgets', 1)), 'building');
    assert.equal(
      builds.get('acme/widgets', 1)!.claimed_by,
      'two',
      'a refresh keeps who claimed it',
    );
    assert.notEqual((await runCli(home, ['builds', '--start', 'b_nope'])).code, 0);
    assert.match((await runCli(home, ['builds'])).stdout, /\tbuilding\tacme\/widgets#1\t/);
  });

  test('--repo takes questions and build requests for that repo only, and beats for that repo', async () => {
    const home = tmp('home');
    const inbox = new Inbox(home);
    const builds = new Builds(home);
    const mine = builds.request({ repo: 'octo-org/api-server', number: 1 });
    builds.request({ repo: 'octo-org/web-app', number: 2 });
    const result = await wait(home, '--repo', 'octo-org/api-server');
    assert.deepEqual(
      result.entries.map((entry) => entry.id),
      [mine.id],
      "repo names match whatever their case; other repos' requests stay queued",
    );
    assert.equal(builds.stateOf(builds.get('octo-org/web-app', 2)), 'queued');
    const beat = JSON.parse(
      readFileSync(path.join(home, 'listeners', 'repo-octo-org-api-server.json'), 'utf8'),
    );
    assert.equal(beat.repo, 'octo-org/api-server');

    // questions carry their story's repo; a wait's cursor starts from now, so ask after it starts
    const waiting = wait(home, '--repo', 'octo-org/api-server', '--type', 'question');
    await new Promise((resolve) => setTimeout(resolve, 300));
    inbox.append({
      type: 'question',
      id: 'q_other',
      story: 's2',
      repo: 'octo-org/web-app',
      text: 'not mine',
    });
    inbox.append({
      type: 'question',
      id: 'q_mine',
      story: 's1',
      repo: 'octo-org/api-server',
      text: 'mine',
    });
    assert.deepEqual(
      (await waiting).entries.map((entry) => entry.id),
      ['q_mine'],
    );
    assert.equal((await runCli(home, ['wait', '--repo', 'not a repo'])).code, 1);
  });
});

describe('an agent that builds a story itself (builds --begin, no panel click)', () => {
  const REPO = 'acme/widgets';
  /** acme/widgets#7's line from status-many, from a bridge started now (it keeps its lists for 5s). */
  const lineOf = async (home: string) => {
    const bridge = await startBridge({ home });
    try {
      return (
        await bridge.call<StatusMany>('POST', '/api/stories/status-many', {
          prs: [{ repo: REPO, number: 7 }],
        })
      ).body.results[0];
    } finally {
      await bridge.close();
    }
  };
  /** A scratch folder `once-upon publish` takes: the fixture story plus the PR's diff. */
  const scratch = () => {
    const src = tmp('scratch');
    githubStory(src);
    writeFileSync(
      path.join(src, 'pr.diff'),
      [
        'diff --git a/src/a.js b/src/a.js',
        '--- a/src/a.js',
        '+++ b/src/a.js',
        '@@ -1,3 +1,4 @@',
        ' one',
        '-two',
        '+TWO',
        '+two and a half',
        ' three',
        'diff --git a/src/b.js b/src/b.js',
        '--- a/src/b.js',
        '+++ b/src/b.js',
        '@@ -10,2 +10,3 @@',
        ' ten',
        '+ten and a half',
        ' eleven',
        '',
      ].join('\n'),
    );
    return src;
  };
  /** A `gh` that answers the PR's head with $FAKE_HEAD, and fails when that is not set (as with no network). */
  const fakeGh = tmp('fake-gh');
  writeFileSync(
    path.join(fakeGh, 'gh'),
    '#!/bin/sh\n[ -n "$FAKE_HEAD" ] && echo "{\\"head\\":{\\"sha\\":\\"$FAKE_HEAD\\"}}" || exit 1\n',
    { mode: 0o755 },
  );
  const begin = (home: string, consumer = 'story-agent', head = '') =>
    runCli(home, ['builds', '--begin', `${REPO}#7`, '--consumer', consumer], {
      PATH: `${fakeGh}:${process.env.PATH}`,
      FAKE_HEAD: head,
    });

  test('the PR page shows Building from the first poll, until the story is published', async () => {
    const home = tmp('home');
    assert.equal((await lineOf(home)).state, 'none');
    const started = await begin(home);
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /building \(acme\/widgets#7\)/);
    const line = await lineOf(home);
    assert.equal(line.state, 'building');
    assert.equal(line.request!.claimed_by, 'story-agent');
    assert.deepEqual(
      new Builds(home).toHand('a-listener'),
      [],
      'claimed, so no listener is handed it',
    );
    const id = new Builds(home).get(REPO, 7)!.id;
    assert.equal((await begin(home)).code, 0);
    assert.equal(new Builds(home).get(REPO, 7)!.id, id, 'again refreshes the one request');
    const src = scratch();
    const published = await runCli(home, ['publish', '--dir', src]);
    assert.equal(published.code, 0, published.stderr);
    assert.equal(
      new Builds(home).get(REPO, 7)!.status,
      'done',
      'building ends at the first publish',
    );
    assert.equal((await lineOf(home)).state, 'ready');
  });

  test('takes a pending request a panel click made, and names who builds it', async () => {
    const home = tmp('home');
    const clicked = new Builds(home).request({ repo: REPO, number: 7 });
    assert.equal((await lineOf(home)).state, 'queued');
    assert.equal((await begin(home)).code, 0);
    const taken = new Builds(home).get(REPO, 7)!;
    assert.equal(taken.id, clicked.id);
    assert.equal(taken.claimed_by, 'story-agent');
    assert.equal((await lineOf(home)).state, 'building');
  });

  test('needs a PR and a --consumer', async () => {
    const home = tmp('home');
    assert.notEqual((await runCli(home, ['builds', '--begin', `${REPO}#7`])).code, 0);
    assert.notEqual(
      (await runCli(home, ['builds', '--begin', 'nonsense', '--consumer', 'x'])).code,
      0,
    );
    assert.equal(new Builds(home).pending().length, 0);
  });

  test('for a PR that has a story, a re-told story at the same head ends it', async () => {
    const home = tmp('home');
    const src = scratch();
    assert.equal((await runCli(home, ['publish', '--dir', src])).code, 0);
    assert.equal((await begin(home)).code, 0);
    const request = new Builds(home).get(REPO, 7)!;
    assert.equal(request.mode, 'rebuild', 'an update at the same head would never be finished');
    assert.equal(request.story, 'acme-widgets-7');
    const line = await lineOf(home);
    assert.equal(line.state, 'ready');
    assert.equal(line.update_state, 'building');
    assert.equal(
      new Builds(home).get(REPO, 7)!.status,
      'pending',
      'the story being there is not enough',
    );
    const again = await runCli(home, ['publish', '--dir', src]);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(new Builds(home).get(REPO, 7)!.status, 'done');
    assert.equal((await lineOf(home)).updating, false);
  });

  test('keeps a Rebuild the panel asked for as a rebuild', async () => {
    const home = tmp('home');
    const src = scratch();
    assert.equal((await runCli(home, ['publish', '--dir', src])).code, 0);
    const asked = new Builds(home).requestRebuild({
      story: 'acme-widgets-7',
      meta: { kind: 'github', repo: REPO, number: 7 },
      mode: 'rebuild_from',
      from_step: 2,
      chapters: 2,
    });
    assert.equal((await begin(home)).code, 0);
    const taken = new Builds(home).get(REPO, 7)!;
    assert.equal(taken.id, asked.id);
    assert.equal(taken.mode, 'rebuild_from');
    assert.equal(taken.from_step, 2);
    assert.equal(taken.claimed_by, 'story-agent');
  });

  test('prints a rebuild from a chapter, with its guidance, so the agent does not tell a new story', async () => {
    const home = tmp('home');
    assert.equal((await runCli(home, ['publish', '--dir', scratch()])).code, 0);
    new Builds(home).requestRebuild({
      story: 'acme-widgets-7',
      meta: { kind: 'github', repo: REPO, number: 7 },
      mode: 'rebuild_from',
      from_step: 2,
      guidance: 'say less about the config',
      chapters: 2,
    });
    const started = await begin(home);
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /building \(acme\/widgets#7\)/);
    assert.match(started.stdout, /Rebuild request, not a new story/);
    assert.match(started.stdout, /from chapter 2/);
    assert.match(started.stdout, /say less about the config/);
    assert.match(started.stdout, /"Rebuilding a story"/);
  });

  test('does not take a request another session is building, but refreshes its own and takes a stale one', async () => {
    const home = tmp('home');
    const builds = new Builds(home);
    const request = builds.request({ repo: REPO, number: 7 });
    builds.claim(request.id, 'repo-acme-widgets');
    const refused = await begin(home);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /already being built by repo-acme-widgets/);
    assert.equal(builds.get(REPO, 7)!.claimed_by, 'repo-acme-widgets', 'the holder keeps it');
    assert.equal((await begin(home, 'repo-acme-widgets')).code, 0, 'its own claim refreshes');
    const all = builds.all();
    const key = Object.keys(all)[0];
    all[key].claimed_at = new Date(Date.now() - SESSION_QUIET_MS - 1000).toISOString();
    builds.save(all);
    assert.equal((await begin(home)).code, 0, 'a stale claim is free');
    assert.equal(builds.get(REPO, 7)!.claimed_by, 'story-agent');
  });

  test('for a PR whose head moved past its story, files an update from the story head', async () => {
    const home = tmp('home');
    const src = scratch();
    const was = 'a'.repeat(40);
    const prJson = path.join(src, 'pr.json');
    writeFileSync(
      prJson,
      JSON.stringify({ ...JSON.parse(readFileSync(prJson, 'utf8')), headRefOid: was }),
    );
    assert.equal((await runCli(home, ['publish', '--dir', src])).code, 0);
    const started = await begin(home, 'story-agent', 'b'.repeat(40));
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /Update request/);
    assert.match(started.stdout, /"Updating a story"/);
    const request = new Builds(home).get(REPO, 7)!;
    assert.equal(request.mode, 'update');
    assert.equal(request.base_sha, was);
    assert.equal((await lineOf(home)).update_kind, 'update');
    // at the same head it is a re-tell
    const same = tmp('home');
    assert.equal((await runCli(same, ['publish', '--dir', src])).code, 0);
    assert.equal((await begin(same, 'story-agent', was)).code, 0);
    assert.equal(new Builds(same).get(REPO, 7)!.mode, 'rebuild');
  });

  test('`done --failed` ends a build the agent gave up on', async () => {
    const home = tmp('home');
    assert.equal((await begin(home)).code, 0);
    assert.equal(
      (await runCli(home, ['done', `${REPO}#7`, '--failed', '--note', 'no checkout'])).code,
      0,
    );
    assert.equal(new Builds(home).get(REPO, 7)!.status, 'failed');
    assert.equal((await lineOf(home)).state, 'none');
  });

  test('the once-upon skill tells an agent to register its build first', () => {
    const skill = readFileSync(
      path.join(import.meta.dirname, '../../../../skills/once-upon/SKILL.md'),
      'utf8',
    );
    const gather = skill.slice(skill.indexOf('1. **Gather.'), skill.indexOf('2. **Plan chapters.'));
    assert.match(gather, /builds --begin/);
  });
});

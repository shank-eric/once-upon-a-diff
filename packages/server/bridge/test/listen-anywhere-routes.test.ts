/** Start listening with nothing to type into: the sessions routes answer with the line to run by hand. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmp, git, writeJson, startBridge, TOKEN, type TestBridge } from './helpers.ts';
import { boardKey } from '@once-upon-a-diff/state/records/page-links/page-key';
import {
  checkoutOf,
  fakeIt2,
  localStory,
  prStory,
} from '@once-upon-a-diff/state/test/board-fixtures';

// findIt2 also looks in the user's own Applications folder: a test without it2 has an empty home
process.env.HOME = tmp('listen-anywhere-home');

const open: TestBridge[] = [];
after(() => Promise.all(open.map((bridge) => bridge.close())));

type Offer = {
  repo: string | null;
  sessions: unknown[];
  line: string;
  storyLine?: string;
  typing: boolean;
};

/** A bridge with an empty session registry, with or without the it2 CLI (a path that does not exist when `it2` is false). */
async function bridgeWith(it2: boolean) {
  const home = tmp('listen-anywhere');
  const sessions = tmp('listen-anywhere-sessions');
  writeJson(path.join(home, 'config.json'), {
    board_sessions_dir: sessions,
    board_it2_path: it2 ? fakeIt2() : path.join(tmp('no-it2'), 'it2'),
    board_status_source: 'registry',
  });
  prStory(home, 'acme-widgets-7', 'acme/widgets', 7);
  const checkout = tmp('listen-anywhere-bare');
  git(checkout, 'init', '-q', '-b', 'main');
  localStory(home, 'local-bare', checkout, 'main');
  localStory(home, 'local-feat-x', checkoutOf('widgets', 'feat/x'), 'feat/x');
  const bridge = await startBridge({ home });
  open.push(bridge);
  const call = <T>(method: string, route: string, body?: unknown, key = boardKey(TOKEN)) =>
    bridge.call<T>(method, route, body, { Authorization: `Bearer ${key}` });
  return { home, bridge, call, checkout };
}

test('without the it2 CLI the sessions routes answer 200 with the line to run by hand, and typing stays refused', async () => {
  const { call } = await bridgeWith(false);
  const byRepo = await call<Offer>('GET', '/api/board/listen-sessions?repo=acme/widgets');
  assert.equal(byRepo.status, 200);
  assert.deepEqual(byRepo.body, {
    repo: 'acme/widgets',
    sessions: [],
    line: '/once-upon-listen acme/widgets --keep',
    typing: false,
  });
  const byStory = await call<Offer>('GET', '/api/board/listen-sessions?story=acme-widgets-7');
  assert.equal(byStory.status, 200);
  assert.equal(byStory.body.repo, 'acme/widgets');
  assert.equal(byStory.body.line, '/once-upon-listen acme/widgets --keep');
  assert.equal(byStory.body.storyLine, '/once-upon-listen --story acme-widgets-7 --keep');
  assert.equal(byStory.body.typing, false);
  // the story's own route, as the local page asks; a checkout with no origin gets the story's line
  const own = await call<Offer>('GET', '/api/stories/local-bare/listen', undefined, TOKEN);
  assert.equal(own.status, 200);
  assert.equal(own.body.repo, null);
  assert.equal(own.body.line, '/once-upon-listen --story local-bare --keep');
  assert.equal(own.body.typing, false);
  assert.equal(
    (
      await call('POST', '/api/board/type', {
        kind: 'listen',
        session: 'abc',
        repo: 'acme/widgets',
      })
    ).status,
    409,
    'typing still needs the tab',
  );
});

test('with the it2 CLI typing is true, and the answer carries the same line', async () => {
  const { call } = await bridgeWith(true);
  const got = await call<Offer>('GET', '/api/board/listen-sessions?repo=acme/widgets');
  assert.equal(got.body.typing, true);
  assert.equal(got.body.line, '/once-upon-listen acme/widgets --keep');
  assert.deepEqual(got.body.sessions, []);
});

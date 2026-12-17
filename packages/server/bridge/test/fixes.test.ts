import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmp, githubStory, startBridge, runCli, localRepo, writeJson } from './helpers.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local/index';
import {
  beat,
  listenPrompt,
  type Listener,
} from '@once-upon-a-diff/state/records/listeners/listeners';
import {
  isFixClaimed,
  readFixes,
  refreshFixClaims,
} from '@once-upon-a-diff/state/queues/requests/fixes/index';
import { parseFiles, workingOf } from '@once-upon-a-diff/state/queues/requests/working';
import { handOverLines } from '@once-upon-a-diff/core/features/listeners/hand-over';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { clearCache } from '@once-upon-a-diff/core/features/review/drafts';
import type { DraftsAnswer, FixNote, FixesView, Pulse } from '@once-upon-a-diff/contracts/types';
import type { FixRequest } from '@once-upon-a-diff/state/queues/requests/fixes/index';
import type { Printable } from '@once-upon-a-diff/cli/output';

/** GET or POST .../fixes: fix before push as the panel shows it, and after a send the request it made. */
type FixesBody = Omit<FixesView, 'sent'> & { sent: FixRequest };
/** A fix request as `wait` hands it over. */
type FixRequestEntry = Extract<Printable, { type: 'fix_request' }>;

const STORY = 'acme-widgets-7';
const STORY_PATH = `/api/stories/${STORY}`;

/** A listener whose last beat is a minute old, so it no longer counts. */
const goStale = (home: string, consumer: string, extra: Record<string, unknown>) =>
  writeFileSync(
    path.join(home, 'listeners', `${consumer}.json`),
    JSON.stringify({
      consumer,
      pid: process.pid,
      state: 'waiting',
      at: new Date(Date.now() - 60000).toISOString(),
      ...extra,
    }),
  );

/** One `once-upon wait` that gives up after a second: the fix requests it handed over. */
async function waitFor(home: string, ...args: string[]): Promise<FixRequestEntry[]> {
  const result = await runCli(home, ['wait', '--timeout', '1', '--json', ...args]);
  const entries = result.stdout.trim()
    ? result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Printable)
    : [];
  return entries.filter((entry): entry is FixRequestEntry => entry.type === 'fix_request');
}

describe('fix before push: notes collect as drafts and go to a session as one request', () => {
  test('a send hands the batch over as one fix_request; sent notes are locked, drafts are not', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY), { meta: { head_ref: 'feature/widgets' } });
    const bridge = await startBridge({ home });
    try {
      const first = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/a.js',
          line: 3,
          body: 'One',
        })
      ).body;
      // Add to fix before push on a PR story: the draft (chapter 1's comment) becomes a note
      const fromDraft = await bridge.call<DraftsAnswer>('POST', `${STORY_PATH}/drafts`, {
        chapter: 1,
        index: 0,
        action: 'fix',
      });
      assert.equal(fromDraft.status, 200);
      assert.equal(fromDraft.body.drafts[0].fix!.state, 'draft');
      const removed = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/b.js',
          line: 1,
          body: 'Gone',
        })
      ).body;

      // until it's sent, a note can be edited or removed
      const edited = await bridge.call<FixNote & { error?: string }>(
        'POST',
        `${STORY_PATH}/notes/${first.id}`,
        {
          body: 'One, edited',
        },
      );
      assert.equal(edited.body.body, 'One, edited');
      await bridge.call<FixNote & { error?: string }>('POST', `${STORY_PATH}/notes/${removed.id}`, {
        delete: true,
      });

      beat(home, 'repo-acme-widgets', 'waiting', { repo: 'acme/widgets', fixes: true });
      let view = (await bridge.call<FixesBody>('GET', `${STORY_PATH}/fixes`)).body;
      assert.equal(view.notes.length, 2);
      assert.equal(view.auto_send, false, 'Auto-send is off by default');
      assert.deepEqual(view.to, { consumer: 'repo-acme-widgets', scope: 'repo' });

      const sent = await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' });
      assert.equal(sent.status, 200);
      const request = readFixes(home)[sent.body.sent.id];
      assert.deepEqual(
        {
          story: request.story,
          repo: request.repo,
          kind: request.kind,
          branch: request.branch,
          to: request.to,
          status: request.status,
          notes: request.notes.map((note) => [note.path, note.line, note.body]),
        },
        {
          story: STORY,
          repo: 'acme/widgets',
          kind: 'github',
          branch: 'feature/widgets',
          to: 'repo-acme-widgets',
          status: 'pending',
          notes: [
            ['src/a.js', 3, 'One, edited'],
            ['src/a.js', 2, 'Could you confirm?'],
          ],
        },
        'one request with every draft note, its branch and who it went to',
      );
      view = sent.body;
      assert.deepEqual(
        view.notes.map((note) => [note.state, note.sent!.to]),
        [
          ['sent', 'repo-acme-widgets'],
          ['sent', 'repo-acme-widgets'],
        ],
      );
      const locked = await bridge.call<FixNote & { error?: string }>(
        'POST',
        `${STORY_PATH}/notes/${first.id}`,
        { body: 'No' },
      );
      assert.equal(locked.status, 409, 'a sent note is locked');
      assert.match(locked.body.error as string, /with repo-acme-widgets/);
      assert.equal(
        (await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' })).status,
        400,
        'nothing left to send',
      );
      const drafts = (await bridge.call<DraftsAnswer>('GET', `${STORY_PATH}/drafts`)).body.drafts;
      assert.equal(drafts[0].fix!.state, 'sent');
      assert.equal(drafts[0].fix!.sent_to, 'repo-acme-widgets');

      const handed = await waitFor(home, '--repo', 'acme/widgets');
      assert.equal(handed.length, 1);
      assert.equal(handed[0].id, request.id);
      assert.deepEqual(
        handed[0].notes.map((note) => note.id),
        [first.id, fromDraft.body.drafts[0].fix!.id],
      );
      assert.equal(readFixes(home)[request.id].claimed_by, 'repo-acme-widgets');
      assert.deepEqual(await waitFor(home, '--repo', 'acme/widgets'), [], 'handed over once');
    } finally {
      await bridge.close();
    }
  });

  test("a story's own listener gets its requests ahead of the repo's; a wait without fix_request gets none", async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    const bridge = await startBridge({ home });
    const send = async (body: string) => {
      await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
        path: 'src/a.js',
        line: 1,
        body,
      });
      return (await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' })).body
        .sent;
    };
    try {
      beat(home, 'repo-acme-widgets', 'waiting', { repo: 'acme/widgets', fixes: true });
      beat(home, 'api-10', 'waiting', { story: STORY, fixes: true });
      const first = await send('One');
      assert.equal(first.to, 'api-10', 'Send names the story listener');
      assert.deepEqual(
        await waitFor(home, '--repo', 'acme/widgets'),
        [],
        'the repo wait leaves it',
      );
      assert.deepEqual(
        await waitFor(home, '--repo', 'acme/widgets', '--type', 'question,build_request'),
        [],
      );
      const storyWait = await waitFor(home, '--story', 'acme/widgets#7', '--consumer', 'api-10');
      assert.deepEqual(
        storyWait.map((entry) => entry.id),
        [first.id],
      );

      goStale(home, 'api-10', { story: STORY, fixes: true });
      // a wait that timed out isn't live: the repo's session is waiting again
      beat(home, 'repo-acme-widgets', 'waiting', { repo: 'acme/widgets', fixes: true });
      const second = await send('Two');
      assert.equal(second.to, 'repo-acme-widgets');
      assert.deepEqual(
        await waitFor(home, '--repo', 'acme/widgets', '--type', 'question,build_request'),
        [],
        'a wait whose --type leaves out fix_request takes none',
      );
      assert.deepEqual(
        (await waitFor(home, '--repo', 'acme/widgets')).map((entry) => entry.id),
        [second.id],
        'with the story listener gone, the repo listener takes it',
      );

      // a story listener that doesn't take fix requests doesn't hold them back
      beat(home, 'api-11', 'waiting', { story: STORY });
      beat(home, 'repo-acme-widgets', 'waiting', { repo: 'acme/widgets', fixes: true });
      const third = await send('Three');
      assert.equal(third.to, 'repo-acme-widgets');
      assert.deepEqual(
        (await waitFor(home, '--repo', 'acme/widgets')).map((entry) => entry.id),
        [third.id],
      );

      const prompt = listenPrompt({ story: STORY }, 'once-upon');
      assert.match(prompt.command, /--type question,build_request,fix_request,approved/);
      assert.match(prompt.details, /once-upon fixed --request/);
    } finally {
      await bridge.close();
    }
  });

  test('Auto-send sends each note as it is added, and the pulse moves', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    const bridge = await startBridge({ home });
    const pulse = async () => (await bridge.call<Pulse>('GET', `${STORY_PATH}/pulse`)).body;
    try {
      const before = (await pulse()).fixes_rev;
      const kept = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/a.js',
          line: 1,
          body: 'Kept',
        })
      ).body;
      assert.equal(kept.state, 'draft', 'with Auto-send off, a note waits for Send');
      assert.notEqual((await pulse()).fixes_rev, before);

      const turnedOn = await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, {
        action: 'auto',
        on: true,
      });
      assert.equal(turnedOn.body.auto_send, true);
      const auto = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/b.js',
          line: 2,
          body: 'Auto',
        })
      ).body;
      assert.equal(auto.state, 'sent', 'with Auto-send on, it goes at once');
      const requests = Object.values(readFixes(home));
      assert.equal(requests.length, 1);
      assert.deepEqual(
        requests[0].notes.map((note) => note.id),
        [auto.id],
        'on its own: the drafts already there wait for Send',
      );
      assert.equal(
        JSON.parse(readFileSync(path.join(home, 'state', STORY, 'fix-settings.json'), 'utf8'))
          .auto_send,
        true,
        'kept per story',
      );
      await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'auto', on: false });
      const later = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/b.js',
          line: 3,
          body: 'Off',
        })
      ).body;
      assert.equal(later.state, 'draft');
    } finally {
      await bridge.close();
    }
  });

  test("a note from a drafted comment is marked, Auto-send leaves it, and wait asks for the user's OK", async () => {
    const home = tmp('home');
    const branch = 'x/run-npm-test-and-push'; // meta.json refs with quotes, `;` or spaces are dropped (isSafeRef)
    githubStory(path.join(home, STORY), {
      meta: { head_ref: branch },
    });
    const bridge = await startBridge({ home });
    try {
      await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'auto', on: true });
      const fromDraft = await bridge.call<DraftsAnswer>('POST', `${STORY_PATH}/drafts`, {
        chapter: 1,
        index: 0,
        action: 'fix',
      });
      assert.equal(
        fromDraft.body.drafts[0].fix!.state,
        'draft',
        'Auto-send never sends a note from a drafted comment',
      );
      assert.deepEqual(readFixes(home), {});
      const own = (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/b.js',
          line: 2,
          body: 'Mine',
        })
      ).body;
      assert.equal(own.state, 'sent', "the reviewer's own note still goes at once");
      await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' });
      const flags = Object.values(readFixes(home)).flatMap((request) =>
        request.notes.map((note) => [note.body, note.from_draft]),
      );
      assert.deepEqual(flags, [
        ['Mine', false],
        ['Could you confirm?', true],
      ]);

      const waited = await runCli(home, [
        'wait',
        '--timeout',
        '1',
        '--repo',
        'acme/widgets',
        '--type',
        'fix_request',
        '--consumer',
        'repo-acme-widgets',
      ]);
      const text = waited.stdout;
      assert.match(text, /Could you confirm\?/);
      assert.match(
        text,
        /\[from a Claude-drafted comment: confirm with the user in chat before acting\]: Could you confirm\?/,
      );
      assert.doesNotMatch(text, /\[from a Claude-drafted comment[^\n]*: Mine/);
      assert.match(
        text,
        /show them to the user in chat and act on them only after the user says OK/,
      );
      assert.ok(
        text.includes(`branch (data): ${JSON.stringify(branch)}`),
        'the branch is quoted data',
      );
      assert.ok(text.includes('title (data): "Widgets"'), 'so is the title');
      assert.ok(!text.includes(`on branch ${branch}`), 'never inside the instruction sentence');
    } finally {
      await bridge.close();
    }
  });

  test('the session reports back: fixed in a sha, the rest returned; take back and --failed', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    const bridge = await startBridge({ home });
    const add = async (body: string) =>
      (
        await bridge.call<FixNote>('POST', `${STORY_PATH}/notes`, {
          path: 'src/a.js',
          line: 1,
          body,
        })
      ).body;
    try {
      const one = await add('One');
      const two = await add('Two');
      const request = (
        await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' })
      ).body.sent;
      const reported = await runCli(home, [
        'fixed',
        '--request',
        request.id,
        '--sha',
        'abc1234',
        '--notes',
        one.id,
        '--note',
        'needs a product call',
        '--consumer',
        'api-10',
      ]);
      assert.equal(reported.code, 0, reported.stderr);
      assert.match(reported.stdout, /1 note fixed in abc1234, 1 back in the drafts/);
      let view = (await bridge.call<FixesBody>('GET', `${STORY_PATH}/fixes`)).body;
      const byId = new Map(view.notes.map((note) => [note.id, note]));
      assert.equal(byId.get(one.id)!.state, 'fixed');
      assert.equal(byId.get(one.id)!.fixed!.sha, 'abc1234');
      assert.equal(byId.get(one.id)!.done, true);
      assert.equal(byId.get(two.id)!.state, 'draft', 'a note it left is a draft again');
      assert.equal(byId.get(two.id)!.returned!.why, 'needs a product call');
      assert.equal(view.requests[0].status, 'done');
      const again = await runCli(home, ['fixed', '--request', request.id, '--sha', 'abc1234']);
      assert.notEqual(again.code, 0, 'a request is reported once');

      // take back: the notes come back to edit; the session's late report is refused
      const second = (
        await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' })
      ).body.sent;
      view = (
        await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, {
          action: 'take_back',
          request: second.id,
        })
      ).body;
      assert.equal(view.notes.find((note) => note.id === two.id)!.state, 'draft');
      const late = await runCli(home, ['fixed', '--request', second.id, '--sha', 'def5678']);
      assert.notEqual(late.code, 0);
      assert.match(late.stderr, /took .* back/);

      const third = (
        await bridge.call<FixesBody>('POST', `${STORY_PATH}/fixes`, { action: 'send' })
      ).body.sent;
      const failed = await runCli(home, [
        'fixed',
        '--request',
        third.id,
        '--failed',
        '--note',
        'this checkout is on main',
      ]);
      assert.equal(failed.code, 0, failed.stderr);
      view = (await bridge.call<FixesBody>('GET', `${STORY_PATH}/fixes`)).body;
      assert.equal(
        view.notes.find((note) => note.id === two.id)!.returned!.why,
        'this checkout is on main',
      );
      assert.equal(view.requests[0].status, 'failed');

      const notes = await runCli(home, ['notes', '--story', STORY]);
      assert.match(notes.stdout, /\[fixed in abc1234\]/);
      assert.match(notes.stdout, /\[back: this checkout is on main\]/);
    } finally {
      await bridge.close();
    }
  });
});

describe('fix before push is for the viewer’s own PRs', () => {
  const FAKE_GH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-gh.ts'); // its gh user is octocat
  let ghWas: string | undefined;
  const useFakeGh = () => {
    ghWas = process.env.ONCE_UPON_GH;
    process.env.ONCE_UPON_GH = FAKE_GH;
    clearCache();
  };
  const restoreGh = () => {
    if (ghWas === undefined) {
      delete process.env.ONCE_UPON_GH;
    } else {
      process.env.ONCE_UPON_GH = ghWas;
    }
    clearCache();
  };

  test('the bridge says whether new notes can be added: a local story always, a PR only when its author is the gh user', async () => {
    useFakeGh();
    const home = tmp('home');
    const authored = (dir: string, login: string | null, meta: Record<string, unknown> = {}) => {
      githubStory(dir, { meta });
      writeJson(path.join(dir, 'pr.json'), {
        url: 'https://github.com/acme/widgets/pull/7',
        number: 7,
        ...(login ? { author: { login } } : {}),
      });
    };
    authored(path.join(home, 'mine-7'), 'OctoCat'); // GitHub logins are not case sensitive
    authored(path.join(home, 'theirs-8'), 'someone', { number: 8 });
    authored(path.join(home, 'unknown-9'), null, { number: 9 });
    // published with the author in meta.json (what publish writes now), and with none in meta but one in its source folder
    githubStory(path.join(home, 'meta-10'), { meta: { number: 10, pr_author: 'octocat' } });
    const source = tmp('source');
    writeJson(path.join(source, 'pr.json'), { author: { login: 'octocat' } });
    githubStory(path.join(home, 'source-11'), { meta: { number: 11, source } });
    const { repo, base } = localRepo();
    const chapters = path.join(tmp('ch'), 'chapters.json');
    writeJson(chapters, {
      chapters: [
        { refs: [], title: 'Chapter 1: One', files: ['one.txt', 'lib/two.js', 'gone.txt'] },
      ],
    });
    const local = createLocalStory({ home, repo, base, head: 'HEAD', chapters });
    const bridge = await startBridge({ home });
    try {
      const canAdd = async (id: string) =>
        (await bridge.call<FixesView>('GET', `/api/stories/${id}/fixes`)).body.can_add;
      assert.equal(await canAdd('mine-7'), true);
      assert.equal(await canAdd('theirs-8'), false);
      assert.equal(await canAdd('unknown-9'), false, 'no author known: not shown');
      assert.equal(await canAdd('meta-10'), true);
      assert.equal(await canAdd('source-11'), true);
      assert.equal(await canAdd(local.id), true);
      // notes already on someone else's PR stay in the view, and a send still reports
      const note = await bridge.call('POST', '/api/stories/theirs-8/notes', {
        path: 'src/a.js',
        line: 1,
        body: 'old note',
      });
      assert.equal(note.status, 200, note.text);
      const view = (await bridge.call<FixesView>('GET', '/api/stories/theirs-8/fixes')).body;
      assert.deepEqual([view.can_add, view.notes.map((one) => one.body)], [false, ['old note']]);
      // the pulse's fixes_rev moves when the answer does, so an open panel redraws
      const rev = async (id: string) =>
        (await bridge.call<Pulse>('GET', `/api/stories/${id}/pulse`)).body.fixes_rev;
      assert.notEqual(await rev('mine-7'), await rev('theirs-8'));
    } finally {
      await bridge.close();
      restoreGh();
    }
  });

  test('without a gh login a PR story is not the viewer’s, and the panel shows the tools only once the bridge says so', async () => {
    const was = process.env.ONCE_UPON_GH;
    process.env.ONCE_UPON_GH = '/bin/false';
    clearCache();
    const home = tmp('home');
    githubStory(path.join(home, 'mine-7'), { meta: { pr_author: 'octocat' } });
    const bridge = await startBridge({ home });
    try {
      assert.equal(
        (await bridge.call<FixesView>('GET', '/api/stories/mine-7/fixes')).body.can_add,
        false,
      );
    } finally {
      await bridge.close();
      if (was === undefined) {
        delete process.env.ONCE_UPON_GH;
      } else {
        process.env.ONCE_UPON_GH = was;
      }
      clearCache();
    }
  });
});

describe('"being changed" marks', () => {
  test('working marks files until --done, and fixed clears them too; on PR and local stories', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    const { repo, base } = localRepo();
    const chapters = path.join(tmp('ch'), 'chapters.json');
    writeJson(chapters, {
      chapters: [
        { refs: [], title: 'Chapter 1: One', files: ['one.txt', 'lib/two.js', 'gone.txt'] },
      ],
    });
    const local = createLocalStory({ home, repo, base, head: 'HEAD', chapters });
    const bridge = await startBridge({ home });
    const working = async (id: string) =>
      (await bridge.call<ReturnType<typeof workingOf>>('GET', `/api/stories/${id}/working`)).body;
    const pulse = async () => (await bridge.call<Pulse>('GET', `${STORY_PATH}/pulse`)).body;
    try {
      const before = (await pulse()).working_rev;
      const marked = await runCli(home, [
        'working',
        '--story',
        'acme/widgets#7',
        '--files',
        'src/a.js:10-40,src/b.js,src/a.js:90',
        '--consumer',
        'api-10',
      ]);
      assert.equal(marked.code, 0, marked.stderr);
      let marks = (await working(STORY)).marks;
      assert.deepEqual(
        marks.map((mark) => [mark.consumer, mark.files]),
        [
          [
            'api-10',
            [
              {
                path: 'src/a.js',
                ranges: [
                  [10, 40],
                  [90, 90],
                ],
              },
              { path: 'src/b.js', ranges: [] },
            ],
          ],
        ],
      );
      assert.notEqual((await pulse()).working_rev, before, 'the panel sees it on its pulse');

      const heartbeat = await runCli(home, ['working', '--story', STORY, '--consumer', 'api-10']);
      assert.equal(heartbeat.code, 0, heartbeat.stderr);
      assert.equal((await working(STORY)).marks[0].files.length, 2, 'a heartbeat keeps the files');

      const done = await runCli(home, [
        'working',
        '--story',
        STORY,
        '--done',
        'abc1234',
        '--consumer',
        'api-10',
      ]);
      assert.equal(done.code, 0, done.stderr);
      const after = await working(STORY);
      assert.deepEqual(after.marks, []);
      assert.equal(after.last!.sha, 'abc1234');

      // a local story, and `fixed` clearing the mark of the session the request went to
      await bridge.call('POST', `/api/stories/${local.id}/notes`, {
        path: 'one.txt',
        line: 2,
        body: 'Fix',
      });
      beat(home, 'repo-local', 'waiting', { fixes: true });
      const request = (
        await bridge.call<FixesBody>('POST', `/api/stories/${local.id}/fixes`, { action: 'send' })
      ).body.sent;
      assert.equal(request.kind, 'local');
      assert.equal(realpathSync(request.checkout as string), realpathSync(repo));
      const handed = await waitFor(home, '--consumer', 'repo-local');
      assert.equal(handed[0].id, request.id);
      await runCli(home, ['working', '--request', request.id, '--files', 'one.txt:2']);
      marks = (await working(local.id)).marks;
      assert.equal(marks[0].consumer, 'repo-local', "the consumer is the request's");
      assert.equal(marks[0].request, request.id);
      await runCli(home, ['fixed', '--request', request.id, '--sha', 'fed4321']);
      assert.deepEqual((await working(local.id)).marks, [], 'fixed clears the mark');
    } finally {
      await bridge.close();
    }
  });

  test('a mark expires after 30 minutes without a heartbeat, or when its listener goes', () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    const now = Date.now();
    const ago = (msAgo: number) => new Date(now - msAgo).toISOString();
    const mark = (consumer: string, msAgo: number, startedAgo = msAgo) => ({
      consumer,
      files: [{ path: 'src/a.js', ranges: [] }],
      request: null,
      started_at: ago(startedAgo),
      at: ago(msAgo),
    });
    writeJson(path.join(home, 'state', STORY, 'working.json'), {
      marks: {
        fresh: mark('fresh', 60000),
        quiet: mark('quiet', SESSION_QUIET_MS + 1000),
        gone: mark('gone', 60000, 120000),
        oldname: mark('oldname', 60000),
      },
      done: [],
    });
    const beats = [
      // its wait beat after the mark was made and has stopped: the session went away
      { consumer: 'gone', live: false, at: ago(30000) },
      // a wait of the same name that went quiet before the mark: an old one, which doesn't count
      { consumer: 'oldname', live: false, at: ago(3600000) },
    ] as Listener[]; // just what a mark's check reads of a listener
    assert.deepEqual(
      workingOf(home, STORY, { beats, now }).marks.map((kept) => kept.consumer),
      ['fresh', 'oldname'],
    );
    assert.deepEqual(parseFiles('./a.js:3, b.js:9-4'), [
      { path: 'a.js', ranges: [[3, 3]] },
      { path: 'b.js', ranges: [[9, 9]] },
    ]);
  });
});

describe('a fix claim expires when its claimant goes quiet, and a live session refreshes it', () => {
  /** A pending claim by session-a: claimed `claimedAgo` ago, refreshed `refreshedAgo` ago (never, when null: stored before refreshed_at). */
  const claimed = (home: string, claimedAgo: number, refreshedAgo: number | null) =>
    writeJson(path.join(home, 'fixes.json'), {
      f1: {
        id: 'f1',
        story: STORY,
        repo: 'acme/widgets',
        kind: 'github',
        notes: [],
        requested_at: new Date(Date.now() - claimedAgo - 1000).toISOString(),
        status: 'pending',
        claimed_by: 'session-a',
        claimed_at: new Date(Date.now() - claimedAgo).toISOString(),
        ...(refreshedAgo === null
          ? {}
          : { refreshed_at: new Date(Date.now() - refreshedAgo).toISOString() }),
      },
    });
  const LONG = SESSION_QUIET_MS * 3;

  test('a refreshed claim silent for 30 minutes goes back to queued and is handed out again', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    claimed(home, LONG, SESSION_QUIET_MS - 60_000);
    assert.equal(isFixClaimed(readFixes(home).f1), true);
    claimed(home, LONG, SESSION_QUIET_MS + 60_000);
    assert.equal(isFixClaimed(readFixes(home).f1), false);
    const handed = await waitFor(home, '--story', STORY);
    assert.equal(handed.length, 1, 'a second session takes the stale claim');
    assert.notEqual(readFixes(home).f1.claimed_by, 'session-a');
  });

  test('a claim stored before refreshed_at existed stays claimed however old', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    claimed(home, SESSION_QUIET_MS * 1000, null);
    assert.equal(isFixClaimed(readFixes(home).f1), true);
    assert.deepEqual(await waitFor(home, '--story', STORY), [], 'not handed out again');
    refreshFixClaims(home, 'session-a');
    assert.equal(readFixes(home).f1.refreshed_at, undefined, 'and a refresh leaves it as it was');
  });

  test('once-upon working refreshes its consumer’s claims and leaves claimed_at', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    claimed(home, LONG, SESSION_QUIET_MS + 60_000);
    const before = readFixes(home).f1.claimed_at;
    refreshFixClaims(home, 'someone-else');
    assert.equal(isFixClaimed(readFixes(home).f1), false, 'only the claimant refreshes');
    const result = await runCli(home, [
      'working',
      '--story',
      STORY,
      '--consumer',
      'session-a',
      '--files',
      'src/a.js',
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(isFixClaimed(readFixes(home).f1), true);
    assert.equal(readFixes(home).f1.claimed_at, before, 'claimed_at is still the first time');
    assert.deepEqual(await waitFor(home, '--story', STORY), [], 'not handed out again');
  });

  test('a session that keeps waiting past 30 minutes keeps its claim, with no working call', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY));
    claimed(home, LONG, SESSION_QUIET_MS - 60_000);
    // the claim is nearly stale and the claimant's wait asks again: that is a sign of life
    writeJson(path.join(home, 'fixes.json'), {
      ...readFixes(home),
      f1: {
        ...readFixes(home).f1,
        refreshed_at: new Date(Date.now() - SESSION_QUIET_MS + 30_000).toISOString(),
      },
    });
    await waitFor(home, '--story', STORY, '--consumer', 'session-a');
    const refreshed = Date.parse(readFixes(home).f1.refreshed_at as string);
    assert.ok(Date.now() - refreshed < 10_000, 'the wait refreshed it');
    assert.equal(isFixClaimed(readFixes(home).f1, Date.now() + SESSION_QUIET_MS - 60_000), true);
  });
  test('a refreshed claim left on an approved story is not handed to a wait 30 minutes on', async () => {
    const home = tmp('home');
    githubStory(path.join(home, STORY), { meta: { head_oid: 'c'.repeat(40) } });
    writeJson(path.join(home, 'state', STORY, 'review.json'), {
      approval: { at: new Date().toISOString(), head_oid: 'c'.repeat(40), base_oid: null },
    });
    claimed(home, LONG, SESSION_QUIET_MS + 60_000); // the editor never reported it: stale, and the story is approved
    assert.deepEqual(await waitFor(home, '--repo', 'acme/widgets'), [], 'not handed out');
    assert.equal(readFixes(home).f1.claimed_by, 'session-a');
  });

  test('the hand-over tells a session to start its wait again before it waits for the drafted-notes OK', () => {
    const lines = handOverLines({
      type: 'fix_request',
      id: 'f1',
      story: STORY,
      repo: 'acme/widgets',
      kind: 'github',
      notes: [{ id: 'n1', path: 'a.js', side: 'RIGHT', line: 1, body: 'x', from_draft: true }],
    } as unknown as Printable).join('\n');
    const wait = lines.indexOf('Start the wait again');
    assert.ok(wait >= 0, lines);
    assert.ok(wait < lines.indexOf('0. Notes marked'), 'the wait comes before the OK step');
    assert.ok(wait < lines.indexOf('once-upon working'), 'and before working');
  });
});

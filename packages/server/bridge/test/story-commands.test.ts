/*
 * `once-upon story <verb>` through the CLI, and skills/once-upon/bin/story.mjs, the shim that runs it: the same stdout, stderr
 * and exit code either way, the `error:` line, the timings line and the publish with its binding. The verbs' own cases run in
 * process in the stories package (story-tool.test.ts); fragments, hunk-ids, story-check, story-quality, coverage and
 * subagent-story run the shim over them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_DIR, githubStory, runCli, tmp, writeJson } from './helpers.ts';
import { forgetSessions, readBinding } from '@once-upon-a-diff/state/records/listeners/binding';

const SHIM = fileURLToPath(new URL('../../../../skills/once-upon/bin/story.mjs', import.meta.url));
const OWNER = 'session-owner-3333';

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,2 +1,4 @@ fn',
  ' before',
  '+one',
  '+two',
  ' after',
  '',
].join('\n');

/** A scratch folder as gather.sh and the planner leave it, its chapter already keyed (a key is random). */
function scratch(narrative = '### Chapter 1: A\n\nIt adds two lines.'): string {
  const dir = tmp('story-commands');
  writeJson(path.join(dir, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/41',
    number: 41,
    title: 'Widgets',
  });
  writeFileSync(path.join(dir, 'pr.diff'), DIFF);
  writeJson(path.join(dir, 'chapters.json'), {
    mode: 'journey',
    chapters: [{ key: 'a', title: 'Chapter 1: A', files: ['src/a.js'], refs: [], narrative }],
  });
  return dir;
}

type Ran = { code: number | string | null | undefined; stdout: string; stderr: string };

/** The shim, in `home`: {code, stdout, stderr}. */
const shim = (home: string, args: string[], env: Record<string, string> = {}): Promise<Ran> =>
  new Promise((resolve) =>
    execFile(
      process.execPath,
      [SHIM, ...args],
      { env: { ...process.env, ONCE_UPON_HOME: home, ...env } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    ),
  );

/** A run's text with its scratch folder named `<D>`, so two folders compare. */
const plain = (ran: Ran, dir: string): Ran => ({
  ...ran,
  stdout: ran.stdout.replaceAll(dir, '<D>'),
  stderr: ran.stderr.replaceAll(dir, '<D>'),
});

const timings = (dir: string): Record<string, unknown>[] =>
  readFileSync(path.join(dir, 'timings.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

test('without a verb or a --dir it prints the usage line and exits 1, with no timings line', async () => {
  const home = tmp('home');
  const dir = scratch();
  for (const args of [['story'], ['story', 'brief'], ['story', 'frob', '--dir', dir]]) {
    const ran = await runCli(home, args);
    assert.equal(ran.code, 1, args.join(' '));
    assert.match(
      ran.stderr,
      /^usage: once-upon story <brief\|build\|check\|publish\|slice\|merge\|shoot> --dir /,
    );
    assert.equal(ran.stdout, '');
  }
  assert.equal(existsSync(path.join(dir, 'timings.jsonl')), false);
});

test('every verb says the same through the shim and through once-upon story', async () => {
  const home = tmp('home');
  const verbs = [
    ['brief'],
    ['build', '--no-bridge'],
    ['check', '--final'],
    ['slice', '--chapter', '1'],
    ['merge'],
    ['merge', '--clear'],
  ];
  const cli = scratch();
  const viaShim = scratch();
  for (const args of verbs) {
    const [first, second] = await Promise.all([
      runCli(home, ['story', ...args, '--dir', cli]),
      shim(home, [...args, '--dir', viaShim]),
    ]);
    assert.deepEqual(plain(first, cli), plain(second, viaShim), args.join(' '));
    assert.equal(first.code, 0, `${args.join(' ')}: ${first.stderr}`);
  }
  assert.equal(
    readFileSync(path.join(cli, 'file-map.json'), 'utf8'),
    readFileSync(path.join(viaShim, 'file-map.json'), 'utf8').replace(viaShim, cli),
  );
});

test('a refused build says error:, exits 1, and leaves a failed timings line', async () => {
  const home = tmp('home');
  const dir = scratch();
  writeJson(path.join(dir, 'chapters.json'), { mode: 'journey', chapters: [] });
  const ran = await runCli(home, ['story', 'build', '--dir', dir, '--no-bridge']);
  assert.equal(ran.code, 1);
  assert.match(ran.stderr, /^error: [\s\S]*src\/a\.js/);
  assert.doesNotMatch(ran.stderr, /once-upon:/);
  const [line] = timings(dir);
  assert.equal(line.command, 'build');
  assert.equal(line.failed, true);
});

test('a verb that works leaves a timings line with its counts, and no failed', async () => {
  const home = tmp('home');
  const dir = scratch();
  await runCli(home, ['story', 'build', '--dir', dir, '--no-bridge']);
  const [line] = timings(dir);
  assert.deepEqual(
    [line.command, line.chapters, line.hunks, line.failed],
    ['build', 1, 1, undefined],
  );
});

test('check exits 1 on a fail, on stdout, and says it failed in the timings line', async () => {
  const home = tmp('home');
  const dir = scratch('');
  const ran = await runCli(home, ['story', 'check', '--dir', dir, '--final']);
  assert.equal(ran.code, 1);
  assert.match(ran.stdout, /^fail shape chapter 1: the chapter has no narrative/m);
  assert.equal(timings(dir)[0].failed, true);
});

/** A live Claude Code session in the registry the CLI reads (this test process stands in for it). */
function registerSession(session: string): void {
  forgetSessions();
  const dir = path.join(CLAUDE_DIR, 'sessions');
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, `${process.pid}.json`), {
    pid: process.pid,
    sessionId: session,
    status: 'idle',
  });
}

test('publish prints nothing on stdout, says where the story went, and keeps the --agent binding through each publish', async () => {
  const home = tmp('home');
  const folder = path.join(tmp('once'), 'acme-widgets-9');
  githubStory(folder);
  writeJson(path.join(folder, 'pr.json'), {
    url: 'https://github.com/acme/widgets/pull/9',
    number: 9,
    title: 'Nine',
  });
  registerSession(OWNER);
  const env = { CLAUDE_CODE_SESSION_ID: OWNER };
  const publish = (...extra: string[]) =>
    runCli(home, ['story', 'publish', '--dir', folder, ...extra], env);
  const first = await publish('--agent', 'ou-fix-cache');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, '');
  assert.match(first.stderr, /^Once Upon a Diff: .*acme-widgets-9$/m);
  assert.match(
    first.stderr,
    /^Story acme-widgets-9\. To answer its panel questions from this session: \/once-upon-listen --story acme-widgets-9$/m,
  );
  assert.equal(readBinding(home, 'acme-widgets-9')?.agent, 'ou-fix-cache');
  await publish('--agent', 'ou-fix-cache'); // the next chapter's publish
  assert.equal(readBinding(home, 'acme-widgets-9')?.session, OWNER);
  await publish('--id', 'other-id'); // --id is not a story verb's flag, and a publish without --agent drops the binding
  assert.equal(readBinding(home, 'acme-widgets-9'), null);
  assert.equal(existsSync(path.join(home, 'other-id')), false);
  assert.equal(
    timings(folder).every((line) => line.command === 'publish' && !line.failed),
    true,
  );
});

test('publish with a bad --agent name says error:, and exits 1', async () => {
  const home = tmp('home');
  const folder = path.join(tmp('once'), 'acme-widgets-9');
  githubStory(folder);
  const ran = await runCli(home, ['story', 'publish', '--dir', folder, '--agent', 'bad name!']);
  assert.equal(ran.code, 1);
  assert.match(ran.stderr, /^error: --agent is the agent's name/);
});

test('build without --no-bridge publishes after the gate, then the findings summary', async () => {
  const home = tmp('home');
  const dir = scratch();
  const ran = await runCli(home, ['story', 'build', '--dir', dir]);
  assert.equal(ran.code, 0, ran.stderr);
  const lines = ran.stderr.trim().split('\n');
  const order = [/^Wrote file-map\.json/, /^Once Upon a Diff: /, /^Story acme-widgets-41\./];
  const places = order.map((pattern) => lines.findIndex((line) => pattern.test(line)));
  assert.ok(
    places.every((place) => place >= 0),
    ran.stderr,
  );
  assert.deepEqual(
    places,
    [...places].sort((one, two) => one - two),
    'gate, then publish',
  );
  assert.match(
    lines.at(-1) as string,
    /^Story checks: /,
    'the findings summary follows the publish',
  );
});

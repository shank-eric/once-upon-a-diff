/**
 * `once-upon editor start|slots`: an editor registers as an editor, with its slots (required), and `editor slots` answers
 * how many are in use with the same function the board uses.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmp, writeJson } from './helpers.ts';
import { idleBoards, stubBoard } from './board-stub.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

after(idleBoards);
const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;
const env = { CLAUDE_CODE_SESSION_ID: SESSION };

const editor = (home: string, ...args: string[]) => runCli(home, ['editor', ...args], env);
const agent = (home: string, ...args: string[]) => runCli(home, ['agent', ...args], env);

test('editor start without --slots is refused, with slots it registers kind editor with its full session', async () => {
  const home = tmp('editor-cli-start');
  const refused = await editor(home, 'start', '--task', 'queue');
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /needs --slots/);
  assert.deepEqual(new AgentRegistry(home).agents(), []);
  const started = await editor(home, 'start', '--slots', '2', '--task', 'queue');
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, new RegExp(`^${SID}:editor-${SID} r_`));
  const [one] = new AgentRegistry(home).agents();
  assert.equal(one.kind, 'editor');
  assert.equal(one.slots, 2);
  assert.equal(one.session, SESSION);
  for (const slots of ['-1', '100']) {
    const out = await editor(home, 'start', 'editor-two', '--slots', slots);
    assert.notEqual(out.code, 0);
    assert.match(out.stderr, /0 to 99/);
  }
  const blank = await editor(home, 'start', 'editor-three', '--slots', '  ');
  assert.notEqual(blank.code, 0);
  assert.match(blank.stderr, /needs --slots/);
});

test('agent start --kind editor is refused and names editor start', async () => {
  const home = tmp('editor-cli-refused');
  const refused = await agent(
    home,
    'start',
    'ed',
    '--kind',
    'editor',
    '--slots',
    '3',
    '--task',
    'x',
  );
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /editor start/);
  assert.deepEqual(new AgentRegistry(home).agents(), []);
});

test('editor slots is the board’s in_use for the same store', async () => {
  const home = tmp('editor-cli-board');
  const sessions = tmp('editor-cli-board-live');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  writeJson(path.join(sessions, `${process.pid}.json`), {
    pid: process.pid,
    sessionId: SESSION,
    cwd: '/work/widgets',
  });
  assert.equal((await editor(home, 'start', '--slots', '4')).code, 0);
  for (const name of ['ou-a', 'ou-b']) {
    assert.equal(
      (await agent(home, 'start', name, '--kind', 'author', '--branch', name, '--task', name)).code,
      0,
    );
  }
  const data = await stubBoard(home, () => new Date()).snapshot();
  const cli = JSON.parse((await editor(home, 'slots', '--json')).stdout);
  assert.equal(data.editors[0].in_use, 2);
  assert.equal(cli.in_use, data.editors[0].in_use);
  assert.equal(cli.slots, data.editors[0].slots);
  // the command's own answer: the editor's session, the free slots and its authors by name, and the one-line text
  assert.equal(cli.sid, SID);
  assert.equal(cli.free, 2);
  assert.deepEqual(cli.authors.map((one: { name: string }) => one.name).sort(), ['ou-a', 'ou-b']);
  assert.match((await editor(home, 'slots')).stdout, /2 of 4 slots in use/);
});

test('editor slots exits non-zero when the editor is not registered', async () => {
  const home = tmp('editor-cli-none');
  const none = await editor(home, 'slots', '--json');
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /no editor/);
});

test('a restart of an editor under its name keeps its slots, not the default', async () => {
  const home = tmp('editor-cli-restart');
  assert.equal((await editor(home, 'start', 'editor-x', '--slots', '2')).code, 0);
  assert.equal((await agent(home, 'start', 'editor-x', '--task', 'again')).code, 0);
  const slots = JSON.parse((await editor(home, 'slots', 'editor-x', '--json')).stdout);
  assert.equal(slots.slots, 2);
  // and an editor restarted through editor start with new slots takes the new ones
  assert.equal((await editor(home, 'start', 'editor-x', '--slots', '5')).code, 0);
  assert.equal(JSON.parse((await editor(home, 'slots', 'editor-x', '--json')).stdout).slots, 5);
});

test('an editor with 0 slots registers, reports 0 free and keeps 0 on a restart', async () => {
  const home = tmp('editor-cli-zero');
  assert.equal((await editor(home, 'start', 'editor-z', '--slots', '0')).code, 0);
  const zero = JSON.parse((await editor(home, 'slots', 'editor-z', '--json')).stdout);
  assert.equal(zero.slots, 0);
  assert.equal(zero.free, 0);
  assert.equal((await agent(home, 'start', 'editor-z', '--task', 'again')).code, 0);
  assert.equal(JSON.parse((await editor(home, 'slots', 'editor-z', '--json')).stdout).slots, 0);
});

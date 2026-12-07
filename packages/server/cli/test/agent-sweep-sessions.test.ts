/**
 * The sweep's rule for a run whose Claude session is gone: any open run but a story review (an editor, a standing helper, a
 * question or plan run included) is stopped at now, outcome "its session ended", by auto-finish, when its session id is not live
 * and the Claude process it started under (its pid, recorded at start) is not running. The process table is a fake `ps` on the
 * PATH (a file of `pid ppid command` rows), so a test says which processes run without starting any; no real ~/.claude: each home
 * names its own session registry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp } from './helpers.ts';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { endSessionRuns } from '@once-upon-a-diff/state/records/agents/registry/sweep';

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000);
const GONE = 'aaaa0001-1111-4222-8333-444444444444';
const LIVE = 'bbbb0002-1111-4222-8333-444444444444';
const sid8 = (session: string) => session.slice(0, 8);
/** A terminal's Claude process that runs, and one that is gone (its pid is in no table). */
const RUNNING_CLAUDE = 5000;
const DEAD_CLAUDE = 5001;

/** A home with its own session registry holding one live session (this test's pid), a fake process table and a ledger. */
function world(rows: string[] = []) {
  const home = tmp('gone-home');
  const sessions = tmp('gone-sessions');
  writeFileSync(path.join(home, 'config.json'), JSON.stringify({ board_sessions_dir: sessions }));
  const live = (session = LIVE) =>
    writeFileSync(
      path.join(sessions, `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: session, cwd: '/tmp', status: 'idle' }),
    );
  live();
  // the table `ps -ax -o pid=,ppid=,command=` answers; a `ps` asked for a start time (the registry's check) is the real one
  const bin = tmp('gone-bin');
  const table = path.join(bin, 'table.txt');
  const fakePs = path.join(bin, 'ps');
  writeFileSync(
    fakePs,
    `#!/bin/sh\ncase "$*" in *lstart*) exec /bin/ps "$@";; esac\ncase "$*" in *comm=*) ;; *) exec awk '{ print }' "$FAKE_PS_TABLE";; esac\n` +
      // the program column (`comm`) is the row's command up to its first option, so a path may hold a space
      `awk '{ pid=$1; ppid=$2; $1=""; $2=""; sub(/^ +/, ""); sub(/ -.*/, ""); print pid, ppid, $0 }' "$FAKE_PS_TABLE" || exit 1\n`,
  );
  chmodSync(fakePs, 0o755);
  const processes = (...more: string[]) => writeFileSync(table, [...rows, ...more].join('\n'));
  processes();
  const verb = (args: string[], env: Record<string, string> = {}) =>
    runVerb(home, args, { PATH: `${bin}:${process.env.PATH}`, FAKE_PS_TABLE: table, ...env });
  const registry = new AgentRegistry(home);
  const run = (name: string, session: string, extra: Record<string, unknown> = {}) =>
    registry.start({
      name,
      sid: sid8(session),
      session,
      claudePid: DEAD_CLAUDE,
      kind: 'helper',
      task: 'x',
      at: hoursAgo(2),
      ...extra,
    });
  const states = () => new Map(registry.agents().map((one) => [one.name, one.state]));
  return { home, sessions, live, registry, run, states, verb, processes };
}

test('sweep stops every open run of a gone session at now, whatever its kind or state, and leaves a review, a live session’s runs and a run with no session', async () => {
  const { verb, registry, run, states } = world();
  run('ed-gone', GONE, { kind: 'editor' });
  run('help-standing', GONE, { standing: true });
  run('help-running', GONE);
  run('help-asked', GONE);
  registry.state('help-asked', { sid: sid8(GONE), state: 'waiting', at: hoursAgo(1) });
  run('auth-plan', GONE, { kind: 'author' });
  registry.state('auth-plan', { sid: sid8(GONE), state: 'plan', at: hoursAgo(1) });
  run('story-review', GONE, { kind: 'storyteller' });
  registry.state('story-review', { sid: sid8(GONE), state: 'review', at: hoursAgo(1) });
  run('help-live', LIVE);
  registry.start({
    name: 'help-hand',
    sid: sid8(GONE),
    kind: 'helper',
    task: 'x',
    at: hoursAgo(2),
  });
  const swept = await verb(['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  assert.deepEqual(
    [...states()].filter(([name]) => name !== 'help-hand'),
    [
      ['ed-gone', 'stopped'],
      ['help-standing', 'stopped'],
      ['help-running', 'stopped'],
      ['help-asked', 'stopped'],
      ['auth-plan', 'stopped'],
      ['story-review', 'waiting'],
      ['help-live', 'running'],
    ],
  );
  assert.equal(
    states().get('help-hand'),
    'running',
    'a run with no recorded session is never judged gone',
  );
  const ended = registry.agents().find((one) => one.name === 'ed-gone');
  assert.equal(ended?.outcome, 'its session ended');
  assert.equal(ended?.autoFinished, true);
  assert.ok(
    Date.now() - (ended?.ended?.getTime() ?? 0) < 60_000,
    'ended now, not at its last event',
  );
  assert.match(swept.stdout, /aaaa0001:ed-gone stopped: its session is gone/);
  const again = await verb(['agent', 'sweep']);
  assert.match(again.stdout, /Nothing to sweep/);
});

test('a stopped author whose branch holds a commit above its start tip and main keeps it on the run; one with none records nothing', async () => {
  const { verb, run, registry } = world();
  const fixture = worktreeFixture();
  git(fixture.main, 'checkout', '-q', '--detach');
  const dir = fixture.add('feat-x');
  run('auth-made', GONE, { kind: 'author', branch: 'feat-x', cwd: fixture.main });
  fixture.commit(dir, 'work');
  run('auth-idle', GONE, { kind: 'author', branch: 'feat-y', cwd: fixture.main });
  const swept = await verb(['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  const made = registry.agents().find((one) => one.name === 'auth-made');
  assert.deepEqual(
    [made?.state, made?.result],
    ['stopped', { commit: git(dir, 'rev-parse', 'HEAD').trim(), branch: 'feat-x' }],
  );
  assert.equal(registry.agents().find((one) => one.name === 'auth-idle')?.result ?? null, null);
});

test('end-session stops an author whose branch is above base and records that commit on the run', () => {
  const { run, registry } = world();
  const fixture = worktreeFixture();
  git(fixture.main, 'checkout', '-q', '--detach');
  const dir = fixture.add('feat-z');
  run('auth-end', LIVE, { kind: 'author', branch: 'feat-z', cwd: fixture.main });
  fixture.commit(dir, 'work');
  endSessionRuns(registry, sid8(LIVE));
  const ended = registry.agents().find((one) => one.name === 'auth-end');
  assert.deepEqual(
    [ended?.state, ended?.result],
    ['stopped', { commit: git(dir, 'rev-parse', 'HEAD').trim(), branch: 'feat-z' }],
  );
});

test('--dry-run says what it would stop and writes nothing', async () => {
  const { verb, registry, run, states } = world();
  run('help-gone', GONE);
  const before = registry.events().length;
  const dry = await verb(['agent', 'sweep', '--dry-run']);
  assert.match(dry.stdout, /aaaa0001:help-gone would be stopped: its session is gone/);
  assert.equal(registry.events().length, before);
  assert.equal(states().get('help-gone'), 'running');
});

test('a scan that cannot be trusted stops nothing: no sessions folder, no live session, an unreadable file with a running pid', async () => {
  const { home, sessions, registry, run, states, verb } = world();
  run('help-gone', GONE);
  const config = path.join(home, 'config.json');
  writeFileSync(config, JSON.stringify({ board_sessions_dir: path.join(sessions, 'missing') }));
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-gone'), 'running', 'a missing folder');
  writeFileSync(config, JSON.stringify({ board_sessions_dir: tmp('gone-empty') }));
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-gone'), 'running', 'an empty folder');
  writeFileSync(path.join(sessions, `${process.pid}.json`), '{ not json');
  writeFileSync(config, JSON.stringify({ board_sessions_dir: sessions }));
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-gone'), 'running', 'a file it cannot read');
  assert.equal(registry.events().filter((one) => one.op === 'finish').length, 0);
});

test('a run whose session id is gone but whose Claude process runs is kept, after a first and a second /clear (the terminal keeps its process)', async () => {
  const { verb, run, states, processes } = world();
  processes(`${RUNNING_CLAUDE} 1 claude`);
  run('ed-cleared', GONE, { kind: 'editor', claudePid: RUNNING_CLAUDE });
  run('help-twice', 'cccc0003-1111-4222-8333-444444444444', { claudePid: RUNNING_CLAUDE });
  run('help-dead', 'dddd0004-1111-4222-8333-444444444444');
  await verb(['agent', 'sweep']);
  assert.equal(states().get('ed-cleared'), 'running');
  assert.equal(states().get('help-twice'), 'running');
  assert.equal(states().get('help-dead'), 'stopped', 'a run whose Claude process is gone is gone');
});

test('a session whose Claude process is gone is stopped though its child processes still run (an MCP server, an orphaned bridge)', async () => {
  const { verb, run, states, processes } = world();
  processes(
    '5002 1 node /x/mcp-server-azuredevops',
    '5003 5002 node /x/once-upon.mjs serve',
    '5004 1 /bin/zsh -c echo claude',
    '5005 1 node /x/claude-helper --claude',
  );
  run('ed-dead', GONE, { kind: 'editor', claudePid: 5002 });
  run('help-orphan', GONE, { claudePid: 5004 });
  run('help-lookalike', GONE, { claudePid: 5005 });
  await verb(['agent', 'sweep']);
  assert.deepEqual(
    [...states()].map(([, state]) => state),
    ['stopped', 'stopped', 'stopped'],
  );
});

test('a run with no recorded process is left unless it is a self run: only the id says anything', async () => {
  const { verb, run, states } = world();
  run('help-old', GONE, { claudePid: null });
  run('self-gone01', GONE, { kind: 'author', claudePid: null });
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-old'), 'running');
  assert.equal(states().get('self-gone01'), 'stopped');
});

test('a process table that cannot be read stops nothing: no answer is not an empty table', async () => {
  const { verb, run, states } = world();
  run('help-gone', GONE);
  const result = await verb(['agent', 'sweep'], { FAKE_PS_TABLE: '/nonexistent' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(states().get('help-gone'), 'running');
});

test('agent start records the Claude process it runs under: the nearest claude ancestor', async () => {
  const { verb, registry, processes } = world();
  processes(
    `${RUNNING_CLAUDE} 1 /opt/bin/claude --flag`,
    `5100 ${RUNNING_CLAUDE} /bin/zsh -c once-upon agent start`,
    `${process.pid} 5100 node once-upon.mjs`,
  );
  const started = await verb(['agent', 'start', 'help-new', '--kind', 'helper', '--task', 'x'], {
    CLAUDE_CODE_SESSION_ID: GONE,
  });
  assert.equal(started.code, 0, started.stderr);
  assert.equal(registry.agents().find((one) => one.name === 'help-new')?.claudePid, RUNNING_CLAUDE);
});

test('a session that comes back and reports replaces the stop: state or finish after a sweep', async () => {
  const { verb, registry, run, states } = world();
  run('help-back', GONE);
  run('help-done', GONE);
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-back'), 'stopped');
  const back = await verb([
    'agent',
    'state',
    'help-back',
    '--state',
    'waiting',
    '--sid',
    sid8(GONE),
  ]);
  assert.equal(back.code, 0, back.stderr);
  assert.equal(states().get('help-back'), 'waiting');
  const done = await verb(['agent', 'finish', 'help-done', '--sid', sid8(GONE)]);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(registry.agents().find((one) => one.name === 'help-done')?.state, 'done');
});

test('a Claude process whose path holds a space keeps its run, and a browser’s native host is no session', async () => {
  const { verb, run, states, processes } = world();
  processes(
    '5200 1 /Users/x/Library/Application Support/Claude/claude-code/2.1/claude --flag',
    '5201 1 /Users/x/.local/bin/claude --chrome-native-host chrome-extension://abc/',
  );
  run('help-desktop', GONE, { claudePid: 5200 });
  run('help-host', 'eeee0005-1111-4222-8333-444444444444', { claudePid: 5201 });
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-desktop'), 'running', 'a desktop-app session is alive');
  assert.equal(states().get('help-host'), 'stopped', 'a native host proves no session');
});

test('a beat records the process it comes from, so a /clear after a resume keeps the run', async () => {
  const { verb, run, states, registry, processes } = world();
  // started under 5001 (gone); resumed as process 5300, which beats
  processes(
    '5300 1 /opt/bin/claude --resume',
    `5301 5300 /bin/zsh -c once-upon beat`,
    `${process.pid} 5301 node once-upon.mjs`,
  );
  run('help-resumed', GONE, { claudePid: DEAD_CLAUDE });
  const beat = await verb(['beat', 'help-resumed', '1/3', 'read', 'x'], {
    CLAUDE_CODE_SESSION_ID: GONE,
  });
  assert.equal(beat.code, 0, beat.stderr);
  assert.equal(registry.agents().find((one) => one.name === 'help-resumed')?.claudePid, 5300);
  await verb(['agent', 'sweep']);
  assert.equal(states().get('help-resumed'), 'running');
});

test('a run that never beats is kept after a resume then /clear: a sibling’s beat from the new process names it, and so does its own state', async () => {
  const { verb, run, states, processes } = world();
  // the editor and a question run started under 5001 (gone); the session was resumed as process 5300, then /cleared
  processes(
    '5300 1 /opt/bin/claude --resume',
    '5301 5300 /bin/zsh -c once-upon',
    `${process.pid} 5301 node once-upon.mjs`,
  );
  run('ed-resumed', GONE, { kind: 'editor' });
  run('ask-resumed', GONE, { kind: 'helper' });
  run('author-resumed', GONE, { kind: 'author' });
  await verb(['agent', 'sweep']);
  assert.equal(
    states().get('ed-resumed'),
    'stopped',
    'with no sign of the new process the run is judged by the old one',
  );

  const fresh = world();
  fresh.processes(
    '5300 1 /opt/bin/claude --resume',
    '5301 5300 /bin/zsh -c once-upon',
    `${process.pid} 5301 node once-upon.mjs`,
  );
  fresh.run('ed-resumed', GONE, { kind: 'editor' });
  fresh.run('author-resumed', GONE, { kind: 'author' });
  const beat = await fresh.verb(['beat', 'author-resumed', '1/3', 'read', 'x'], {
    CLAUDE_CODE_SESSION_ID: GONE,
  });
  assert.equal(beat.code, 0, beat.stderr);
  await fresh.verb(['agent', 'sweep']);
  assert.equal(
    fresh.states().get('ed-resumed'),
    'running',
    'the editor never beats, its author does',
  );
  assert.equal(fresh.states().get('author-resumed'), 'running');

  const asked = world();
  asked.processes(
    '5300 1 /opt/bin/claude --resume',
    '5301 5300 /bin/zsh -c once-upon',
    `${process.pid} 5301 node once-upon.mjs`,
  );
  asked.run('ask-resumed', GONE, { kind: 'helper' });
  await asked.verb(['agent', 'state', 'ask-resumed', '--state', 'waiting'], {
    CLAUDE_CODE_SESSION_ID: GONE,
  });
  await asked.verb(['agent', 'sweep']);
  assert.equal(asked.states().get('ask-resumed'), 'waiting');
});

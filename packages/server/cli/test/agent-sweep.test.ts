/**
 * The 24-hour sweep: a run that should be beating and has been silent for a day is closed with a `finish --state stopped
 * --by sweep`, so the ledger's last line for it closes. A run parked on you (a question, a plan check, a story review) is
 * never swept, however old, and neither is a standing helper or an editor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

const ago = (hours: number) => new Date(Date.now() - hours * 3600 * 1000);
const SID = 'abcdef01';

const SESSION = `${SID}-1111-4222-8333-444444444444`;

function world() {
  const home = tmp('sweep-home');
  const ledger = path.join(tmp('sweep-notes'), 'ledger.md');
  const projects = tmp('sweep-projects');
  writeFileSync(ledger, '');
  writeJson(path.join(home, 'config.json'), {
    board_ledger_file: ledger,
    board_projects_dir: projects,
  });
  const registry = new AgentRegistry(home, { ledger, progress: null });
  const states = () => new Map(registry.agents().map((one) => [one.name, one.state]));
  /** A run's subagent transcript, last written `minutes` ago. */
  const transcript = (name: string, minutes: number) => {
    const dir = path.join(projects, 'proj', SESSION, 'subagents');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `agent-${name}.jsonl`);
    writeFileSync(file, '');
    writeJson(path.join(dir, `agent-${name}.meta.json`), { description: `${name}: do it` });
    const when = new Date(Date.now() - minutes * 60 * 1000);
    utimesSync(file, when, when);
  };
  return { home, ledger, registry, states, transcript };
}

test('agent sweep stops a running or fixing run silent for 25 hours, by sweep, with a ledger line that closes it', async () => {
  const { home, ledger, registry, states } = world();
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  registry.start({ name: 'ou-fix', sid: SID, kind: 'author', task: 'x', at: ago(30) });
  registry.state('ou-fix', { state: 'fixing', at: ago(26) });
  const swept = await runVerb(home, ['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  assert.deepEqual(
    [...states()],
    [
      ['ou-dead', 'stopped'],
      ['ou-fix', 'stopped'],
    ],
  );
  const finish = registry.events().filter((one) => one.op === 'finish');
  assert.deepEqual(
    finish.map((one) => [one.name, one.state, one.by]),
    [
      ['ou-dead', 'stopped', 'sweep'],
      ['ou-fix', 'stopped', 'sweep'],
    ],
  );
  assert.match(readFileSync(ledger, 'utf8'), /\[stopped\] sid:abcdef01 ou-dead/);
});

test('agent sweep leaves a 23-hour run, a beat is a sign of life, and a second sweep writes nothing', async () => {
  const { home, registry, states } = world();
  registry.start({ name: 'ou-fresh', sid: SID, kind: 'author', task: 'x', at: ago(23) });
  registry.start({ name: 'ou-beating', sid: SID, kind: 'author', task: 'x', at: ago(40) });
  registry.beat('ou-beating', { sid: SID, n: 1, of: 4, step: 'read', at: ago(2) });
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  await runVerb(home, ['agent', 'sweep']);
  assert.deepEqual(
    [...states()],
    [
      ['ou-fresh', 'running'],
      ['ou-beating', 'running'],
      ['ou-dead', 'stopped'],
    ],
  );
  const before = registry.events().length;
  await runVerb(home, ['agent', 'sweep']);
  assert.equal(registry.events().length, before);
});

test('agent sweep never closes a run parked on you: a question, a plan check or a story review, however old', async () => {
  const { home, registry, states } = world();
  for (const name of ['ou-asked', 'ou-plan', 'ou-review']) {
    registry.start({ name, sid: SID, kind: 'author', task: 'x', at: ago(100) });
  }
  registry.state('ou-asked', { state: 'waiting', outcome: 'which?', at: ago(80) });
  registry.state('ou-plan', { state: 'plan', at: ago(80) });
  registry.state('ou-review', { state: 'review', outcome: 'story abc', at: ago(80) });
  const swept = await runVerb(home, ['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  assert.deepEqual(
    [...states()],
    [
      ['ou-asked', 'waiting'],
      ['ou-plan', 'plan'],
      ['ou-review', 'waiting'],
    ],
  );
});

test('agent sweep leaves every helper (standing or not) and an editor registered as a helper, however silent', async () => {
  const { home, registry, states } = world();
  registry.start({ name: 'a-lookup', sid: SID, kind: 'helper', task: 'x', at: ago(25) });
  // the live editor skill registers the editor as a helper, and an editor never beats
  registry.start({ name: 'editor-abcdef01', sid: SID, kind: 'helper', task: 'q', at: ago(90) });
  registry.start({ name: 'a-scout', sid: SID, kind: 'research', task: 'x', at: ago(25) });
  registry.start({ name: 'tell-quiet', sid: SID, kind: 'storyteller', task: 'x', at: ago(25) });
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  registry.start({ name: 'review-dead', sid: SID, kind: 'critic', task: 'x', at: ago(25) });
  const swept = await runVerb(home, ['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  assert.deepEqual(
    [...states()],
    [
      ['a-lookup', 'running'],
      ['editor-abcdef01', 'running'],
      ['a-scout', 'running'],
      ['tell-quiet', 'running'],
      ['ou-dead', 'stopped'],
      ['review-dead', 'stopped'],
    ],
  );
});

test('agent sweep leaves a standing helper and an editor, and --dry-run writes nothing', async () => {
  const { home, registry, states } = world();
  registry.start({
    name: 'backlog-clerk',
    sid: SID,
    kind: 'helper',
    standing: true,
    task: 'clerk',
    at: ago(90),
  });
  registry.start({
    name: 'editor-one',
    sid: SID,
    kind: 'editor',
    slots: 3,
    task: 'q',
    at: ago(90),
  });
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  const dry = await runVerb(home, ['agent', 'sweep', '--dry-run']);
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /ou-dead/);
  assert.equal(states().get('ou-dead'), 'running');
  await runVerb(home, ['agent', 'sweep']);
  assert.deepEqual(
    [...states()],
    [
      ['backlog-clerk', 'running'],
      ['editor-one', 'running'],
      ['ou-dead', 'stopped'],
    ],
  );
});

test('agent start sweeps as it writes', async () => {
  const { home, registry, states } = world();
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  const started = await runVerb(home, [
    'agent',
    'start',
    'ou-new',
    '--kind',
    'author',
    '--branch',
    'ou-new',
    '--sid',
    SID,
    '--task',
    'y',
  ]);
  assert.equal(started.code, 0, started.stderr);
  assert.equal(states().get('ou-dead'), 'stopped');
  assert.equal(states().get('ou-new'), 'running');
});

test('agent finish does not sweep first: a silent run’s own finish still records its commit', async () => {
  const { home, registry } = world();
  registry.start({ name: 'ou-late', sid: SID, kind: 'author', task: 'x', at: ago(26) });
  const finished = await runVerb(home, [
    'agent',
    'finish',
    'ou-late',
    '--sid',
    SID,
    '--commit',
    'abc1234',
  ]);
  assert.equal(finished.code, 0, finished.stderr);
  const [one] = registry.agents();
  assert.equal(one.state, 'done');
  assert.equal(one.result?.commit, 'abc1234');
});

test('agent sweep leaves a parent session’s own run (self-XXXXXX): a long session beats no one', async () => {
  const { home, registry, states } = world();
  registry.start({ name: 'self-ab12cd', sid: SID, kind: 'author', task: 'x', at: ago(100) });
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: ago(25) });
  await runVerb(home, ['agent', 'sweep']);
  assert.deepEqual(
    [...states()],
    [
      ['self-ab12cd', 'running'],
      ['ou-dead', 'stopped'],
    ],
  );
});

const min = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

test('agent sweep ends an author or critic whose transcript has been silent 30 minutes, by auto-finish, so its own finish still replaces it', async () => {
  const { home, registry, states, transcript } = world();
  registry.start({ name: 'ou-dead', sid: SID, kind: 'author', task: 'x', at: min(60) });
  registry.start({ name: 'ou-crit', sid: SID, kind: 'critic', task: 'x', at: min(60) });
  registry.start({ name: 'ou-live', sid: SID, kind: 'author', task: 'x', at: min(60) });
  registry.start({ name: 'ou-beat', sid: SID, kind: 'author', task: 'x', at: min(60) });
  registry.start({ name: 'ou-help', sid: SID, kind: 'helper', task: 'x', at: min(60) });
  registry.start({ name: 'ou-plain', sid: SID, kind: 'author', task: 'x', at: min(60) });
  registry.beat('ou-beat', { sid: SID, n: 2, of: 5, step: 'code', at: min(5) });
  transcript('ou-dead', 40);
  transcript('ou-crit', 40);
  transcript('ou-live', 5);
  transcript('ou-beat', 40);
  transcript('ou-help', 40);
  const swept = await runVerb(home, ['agent', 'sweep']);
  assert.equal(swept.code, 0, swept.stderr);
  assert.deepEqual(
    [...states()],
    [
      ['ou-dead', 'failed'],
      ['ou-crit', 'failed'],
      ['ou-live', 'running'],
      ['ou-beat', 'running'],
      ['ou-help', 'running'],
      ['ou-plain', 'running'],
    ],
  );
  const finish = registry.events().filter((one) => one.op === 'finish');
  assert.deepEqual(
    finish.map((one) => [one.name, one.by]),
    [
      ['ou-dead', 'auto-finish'],
      ['ou-crit', 'auto-finish'],
    ],
  );
  const late = await runVerb(home, [
    'agent',
    'finish',
    'ou-dead',
    '--sid',
    SID,
    '--commit',
    'abc1234',
  ]);
  assert.equal(late.code, 0, late.stderr);
  assert.equal(states().get('ou-dead'), 'done');
});

test('agent sweep keeps a run that waits for the heavy lock (a live waiter record), not one with none', async () => {
  const { home, registry, states, transcript } = world();
  const lock = path.join(tmp('sweep-lock'), 'lock');
  mkdirSync(`${lock}-waiters`);
  writeFileSync(path.join(`${lock}-waiters`, `ou-wait.${process.pid}`), '');
  registry.start({ name: 'ou-wait', sid: SID, kind: 'author', task: 'x', at: min(60) });
  transcript('ou-wait', 40);
  await runVerb(home, ['agent', 'sweep'], { ONCE_UPON_HEAVY_LOCK: lock });
  assert.equal(states().get('ou-wait'), 'running');
  // the same run with no waiter record is ended
  await runVerb(home, ['agent', 'sweep'], {
    ONCE_UPON_HEAVY_LOCK: path.join(tmp('sweep-lock2'), 'lock'),
  });
  assert.equal(states().get('ou-wait'), 'failed');
});

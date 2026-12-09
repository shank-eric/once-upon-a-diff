/**
 * `agent auto-beat` (the subagent PostToolUse and SubagentStart hooks' verb): a progress line for every subagent and, for one
 * nobody registered, a hook row in the ledger with no card. A registered run's milestone N/M is reused and never overwritten.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';

const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;
// the progress line shape the iTerm rows (cc-status-hook.sh) and the ledger read: `- H:MM AM name N/M step note`
const LINE = /^- \d+:\d+ [AP]M (\S+) (\d+\/\d+) (\w+)(?:: (.*))?$/;

function world() {
  const home = tmp('autobeat-home');
  const notes = tmp('autobeat-notes');
  const ledger = path.join(notes, 'ledger.md');
  const progress = path.join(notes, 'progress.md');
  writeFileSync(ledger, '');
  writeFileSync(progress, '');
  writeJson(path.join(home, 'config.json'), {
    board_ledger_file: ledger,
    board_progress_file: progress,
  });
  const registry = new AgentRegistry(home, { ledger, progress });
  const projects = tmp('autobeat-projects');
  const subagent = (meta: Record<string, unknown> | null, id: string) => {
    const dir = path.join(projects, 'proj', SESSION, 'subagents');
    mkdirSync(dir, { recursive: true });
    const transcript = path.join(dir, `agent-${id}.jsonl`);
    writeFileSync(transcript, '');
    if (meta) {
      writeJson(path.join(dir, `agent-${id}.meta.json`), meta);
    }
    return transcript;
  };
  const beat = (transcript: string, extra: string[] = []) =>
    runVerb(home, [
      'agent',
      'auto-beat',
      '--transcript',
      transcript,
      '--session',
      SESSION,
      ...extra,
    ]);
  const lines = () => readFileSync(progress, 'utf8').split('\n').filter(Boolean);
  const events = () =>
    readFileSync(path.join(home, 'agents.jsonl'), 'utf8').split('\n').filter(Boolean);
  return { home, ledger, registry, subagent, beat, lines, events };
}

test('a PostToolUse for a registered run writes a progress line under its name with its milestone N/M and step, and no event', async () => {
  const { registry, subagent, beat, lines, events } = world();
  registry.start({ name: 'ou-run', sid: SID, kind: 'author', task: 'x' });
  registry.beat('ou-run', { n: 2, of: 6, step: 'plan', note: 'milestone' });
  const before = events();
  const out = await beat(subagent({ description: 'ou-run: build it' }, 'a1'), [
    '--type',
    'once-upon-author',
    '--tool',
    'Read',
    '--detail',
    'hook-setup.ts',
  ]);
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout + out.stderr, '');
  assert.deepEqual(events(), before, "a progress line is no event: the run's beat is untouched");
  assert.equal(registry.agents()[0].beat?.n, 2);
  const last = lines().at(-1) ?? '';
  const [, name, milestone, step, note] = last.match(LINE) ?? [];
  assert.deepEqual([name, milestone, step, note], ['ou-run', '2/6', 'plan', 'hook-setup.ts']);
  assert.equal(registry.agents().length, 1, 'no row opened for a registered run');
});

test('a subagent with no ledger row gets a hook row (a helper, no card) and a line, once, and its stop ends it done', async () => {
  const { home, registry, subagent, beat, lines } = world();
  const transcript = subagent({ description: "Detail unPR'd branches" }, 'ac1fa7d15b66fb734');
  assert.equal(
    (await beat(transcript, ['--type', 'lookup'])).code,
    0,
    'SubagentStart: the row only',
  );
  assert.equal(lines().length, 0);
  for (const tool of ['Bash', 'mcp__dialog__fetch']) {
    await beat(transcript, ['--type', 'lookup', '--tool', tool, '--detail', 'step']);
  }
  const rows = registry.agents();
  assert.equal(rows.length, 1, 'the second call opens no second row');
  assert.equal(rows[0].name, 'detail-unpr-d-branches-ac1fa7');
  assert.equal(rows[0].kind, 'helper');
  assert.equal(rows[0].hookRow, true);
  assert.equal(rows[0].card, null, 'no card');
  assert.deepEqual(new BacklogStore(home).items(), [], 'no card is stored for it');
  assert.deepEqual(
    lines().map((line) => (line.match(LINE) ?? []).slice(1, 4)),
    [
      ['detail-unpr-d-branches-ac1fa7', '1/1', 'working'],
      ['detail-unpr-d-branches-ac1fa7', '1/1', 'working'],
    ],
  );
  // no description yet (the meta file is written later): the same row is found by its id, not a second one
  const bare = subagent(null, 'b2b2b2b2b2b2');
  await beat(bare, ['--type', 'Explore']);
  await beat(bare, ['--type', 'Explore', '--tool', 'Grep']);
  assert.deepEqual(
    registry.agents().map((one) => one.name),
    ['detail-unpr-d-branches-ac1fa7', 'explore-b2b2b2'],
  );
  // the stop (meta finished) ends the hook row, found by its id
  writeJson(transcript.replace(/\.jsonl$/, '.meta.json'), {
    description: 'Other words now',
    finished: true,
  });
  const stop = await runVerb(home, ['agent', 'auto-finish', '--transcript', transcript]);
  assert.match(stop.stdout, /detail-unpr-d-branches-ac1fa7 auto-finished/);
  assert.deepEqual(
    registry.agents().map((one) => [one.name, one.state]),
    [
      ['detail-unpr-d-branches-ac1fa7', 'done'],
      ['explore-b2b2b2', 'running'],
    ],
  );
});

test('an automatic line never replaces a milestone: the run keeps its N/M after many tool calls', async () => {
  const { registry, subagent, beat } = world();
  registry.start({ name: 'ou-run', sid: SID, kind: 'author', task: 'x' });
  const transcript = subagent({ name: 'ou-run' }, 'a9');
  for (let beatNo = 1; beatNo <= 3; beatNo++) {
    registry.beat('ou-run', { n: beatNo, of: 5, step: 'code', note: 'milestone' });
    await beat(transcript, ['--tool', 'Edit', '--detail', 'x.ts']);
    assert.deepEqual(
      registry.agents()[0].beat && [registry.agents()[0].beat?.n, registry.agents()[0].beat?.of],
      [beatNo, 5],
    );
  }
});

test("a transcript that is not a subagent's, or no input, changes nothing", async () => {
  const { registry, lines, beat } = world();
  const out = await beat('/tmp/not-a-subagent.jsonl', ['--tool', 'Read']);
  assert.equal(out.code, 0);
  assert.equal((await runVerb(tmp('x'), ['agent', 'auto-beat'])).code, 0);
  assert.deepEqual([registry.agents().length, lines().length], [0, 0]);
});

test('a SubagentStart with no meta yet opens no hook row: the first PostToolUse decides', async () => {
  const { registry, subagent, beat } = world();
  const transcript = subagent(null, 'c3c3c3c3c3');
  await beat(transcript, ['--type', 'lookup']);
  assert.equal(registry.agents().length, 0);
  await beat(transcript, ['--type', 'lookup', '--tool', 'Grep']);
  assert.equal(registry.agents().length, 1);
});

test('a hook row opened beside a registered run is ended by the stop, with the run', async () => {
  const { registry, subagent, beat, home } = world();
  registry.start({ name: 'ou-run', sid: SID, kind: 'helper', task: 'x' });
  const transcript = subagent(null, 'd4d4d4d4d4');
  await beat(transcript, ['--tool', 'Read']);
  assert.equal(registry.agents().length, 2, 'no meta named the run: a hook row opened');
  writeJson(transcript.replace(/\.jsonl$/, '.meta.json'), { name: 'ou-run', finished: true });
  await runVerb(home, ['agent', 'auto-finish', '--transcript', transcript]);
  assert.deepEqual(
    registry.agents().map((one) => one.state),
    ['done', 'done'],
  );
});

test("a hook row records the Claude pid it was given, so a dead session's row can be swept", async () => {
  const { registry, subagent, beat } = world();
  await beat(subagent({ description: 'lookup: find it' }, 'e5e5e5e5e5'), ['--claude-pid', '4242']);
  assert.equal(registry.agents()[0].claudePid, 4242);
});

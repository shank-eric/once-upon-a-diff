/** The optional extras: the status line snippet, the require-beats hook and the subagent status line, with a fresh home. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from './helpers.ts';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { OPEN_STATES, END_STATES } from '@once-upon-a-diff/contracts/files/agent-states';
import { ledgerLine } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { CLI_BIN, ROOT, runScript, writeExecutable } from './script-helpers.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

const has = (cmd: string) => {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

test(
  'statusline-snippet.sh writes <home>/statusline/<sid>.json, and nothing without a home',
  { skip: !has('jq') },
  async () => {
    const home = tmp('snippet');
    const input = JSON.stringify({
      session_id: 'abc-123',
      context_window: { used_percentage: 42 },
      rate_limits: { five_hour: { used_percentage: 5 } },
    });
    const run = await runScript(
      path.join(ROOT, 'extras/statusline-snippet.sh'),
      [],
      { ONCE_UPON_HOME: home },
      input,
    );
    assert.equal(run.code, 0);
    assert.equal(run.stdout, '');
    const written = JSON.parse(readFileSync(path.join(home, 'statusline/abc-123.json'), 'utf8'));
    assert.equal(written.context, 42);
    assert.equal(written.session_id, 'abc-123');
    const none = path.join(tmp('snippet-none'), 'missing');
    await runScript(
      path.join(ROOT, 'extras/statusline-snippet.sh'),
      [],
      { ONCE_UPON_HOME: none },
      input,
    );
    assert.throws(() => readFileSync(path.join(none, 'statusline/abc-123.json')));
  },
);

// Spawns bash (a real signal to a real script run): a pure rule could not show the trap fires on SIGTERM.
test(
  'statusline-snippet.sh leaves no .tmp when it is killed mid-write',
  { skip: !has('jq') },
  async () => {
    const home = tmp('snippet-kill');
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    const marker = path.join(home, 'jq-started');
    // a jq stand-in: the session id read works, the write hangs after a first byte until the run is killed
    writeExecutable(
      path.join(bin, 'jq'),
      `case "$*" in *--argjson*) printf '{' ; : > '${marker}'; exec sleep 30 ;; esac
exec '${execFileSync('which', ['jq'], { encoding: 'utf8' }).trim()}' "$@"`,
    );
    const child = spawn(path.join(ROOT, 'extras/statusline-snippet.sh'), [], {
      env: { ...process.env, ONCE_UPON_HOME: home, PATH: `${bin}:${process.env.PATH}` },
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
    });
    const closed = new Promise((resolve) => child.on('close', resolve));
    child.stdin.end(
      JSON.stringify({ session_id: 'abc-123', context_window: { used_percentage: 42 } }),
    );
    await waitFor(() => existsSync(marker), { label: 'the slow jq started writing' });
    const dir = path.join(home, 'statusline');
    assert.equal(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 1);
    process.kill(-child.pid!, 'SIGTERM');
    await closed;
    assert.deepEqual(readdirSync(dir), []);
  },
);

test(
  'require-beats.sh lets a brief with `once-upon beat` and an open run or no-beats through and stops one without a beat or a run',
  { skip: !has('python3') },
  async () => {
    const hook = path.join(ROOT, 'extras/hooks/require-beats.sh');
    const home = tmp('require-beats-home');
    const bin = tmp('require-beats-bin');
    writeExecutable(path.join(bin, 'once-upon'), `exec "${process.execPath}" "${CLI_BIN}" "$@"`);
    const env = { ONCE_UPON_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const registry = new AgentRegistry(home);
    registry.start({ name: 'x', sid: 'abcdef01', kind: 'author', task: 'x' });
    registry.start({ name: 'old', sid: 'abcdef01', kind: 'author', task: 'x' });
    registry.finish('old', { state: 'done' });
    const brief = (prompt: string) => JSON.stringify({ tool_input: { prompt } });
    for (const prompt of [
      'post beats with once-upon beat x 1/6',
      'run fnm exec --using=24 once-upon beat x 1/6 read',
      'post beats with once-upon beat <tag> 1/6',
    ]) {
      assert.equal((await runScript(hook, [], env, brief(prompt))).code, 0, prompt);
    }
    const prose =
      'Post beats with the once-upon beat line below. fnm exec --using=24 once-upon beat x 1/3 read';
    assert.equal(
      (await runScript(hook, [], env, brief(prose))).code,
      0,
      'prose before the beat line',
    );
    const proseGhost = prose.replace(' x 1/3', ' ghost 1/3');
    assert.equal(
      (await runScript(hook, [], env, brief(proseGhost))).code,
      2,
      'prose then an unregistered name',
    );
    assert.equal((await runScript(hook, [], env, brief('do it. no-beats'))).code, 0);
    const stopped = await runScript(hook, [], env, brief('do it'));
    assert.equal(stopped.code, 2);
    assert.match(stopped.stderr, /once-upon beat <tag> <N>\/<M>/);
    assert.equal((await runScript(hook, [], env, brief('use the shell script x 1/6'))).code, 2);
    for (const name of ['ghost', 'old']) {
      const unregistered = await runScript(
        hook,
        [],
        env,
        brief(`post beats with once-upon beat ${name} 1/6`),
      );
      assert.equal(unregistered.code, 2, name);
      assert.match(unregistered.stderr, new RegExp(`${name} has no open run`));
      assert.match(unregistered.stderr, /once-upon dispatch/);
      assert.match(unregistered.stderr, /once-upon agent start/);
    }
    const bypass = await runScript(hook, [], env, brief('once-upon beat ghost 1/6. no-beats'));
    assert.equal(bypass.code, 0);
  },
);

test(
  'require-beats.sh lets a launch through and says so on stderr when the registry cannot be read',
  { skip: !has('python3') },
  async () => {
    const hook = path.join(ROOT, 'extras/hooks/require-beats.sh');
    const bin = tmp('require-beats-broken-bin');
    writeExecutable(path.join(bin, 'once-upon'), 'echo not json; exit 1');
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const run = await runScript(
      hook,
      [],
      env,
      JSON.stringify({ tool_input: { prompt: 'once-upon beat ghost 1/6' } }),
    );
    assert.equal(run.code, 0);
    assert.match(run.stderr, /could not read the agent registry/);
  },
);

test(
  'subagent-statusline.py shows the newest beat from board_progress_file and reads no personal path',
  { skip: !has('python3') },
  async () => {
    const home = tmp('substatus');
    const progress = path.join(home, 'progress.md');
    writeJson(path.join(home, 'config.json'), { board_progress_file: progress });
    writeFileSync(progress, '- 1:00 PM stage-b 2/5 tests: halfway\n');
    const row = JSON.stringify({
      id: 't1',
      name: 'stage-b',
      description: 'stage-b build',
      status: 'running',
      columns: 100,
    });
    const run = await runScript(
      '/usr/bin/env',
      ['python3', path.join(ROOT, 'extras/subagent-statusline.py')],
      { ONCE_UPON_HOME: home },
      row,
    );
    assert.equal(run.code, 0, run.stderr);
    const out = JSON.parse(run.stdout.trim().split('\n')[0]);
    assert.equal(out.id, 't1');
    assert.match(out.content, /tests/);
    assert.match(out.content, /2\/5 40%/);
  },
);

test(
  'subagent-statusline.py names the model from the ledger on a row with a beat, and nothing extra with no model',
  { skip: !has('python3') },
  async () => {
    const home = tmp('substatus-model');
    const progress = path.join(home, 'progress.md');
    const ledger = path.join(home, 'ledger.md');
    writeJson(path.join(home, 'config.json'), {
      board_progress_file: progress,
      board_ledger_file: ledger,
    });
    writeFileSync(
      progress,
      '- 1:00 PM with-model 2/5 tests: halfway\n- 1:00 PM no-model 2/5 tests: halfway\n- 1:00 PM effort-only 2/5 tests: halfway\n',
    );
    writeFileSync(
      ledger,
      '- [running] sid:abcdef01 with-model (sonnet, high) — build it — started 1:00 PM ET, 11/11\n' +
        '- [running] sid:abcdef01 no-model — build it — started 1:00 PM ET, 11/11\n' +
        '- [running] sid:abcdef01 effort-only (high) — build it — started 1:00 PM ET, 11/11\n',
    );
    const content = async (name: string) => {
      const run = await runScript(
        '/usr/bin/env',
        ['python3', path.join(ROOT, 'extras/subagent-statusline.py')],
        { ONCE_UPON_HOME: home },
        JSON.stringify({
          id: 't1',
          name,
          description: name,
          status: 'running',
          session_id: 'abcdef01xyz',
        }),
      );
      assert.equal(run.code, 0, run.stderr);
      return JSON.parse(run.stdout.trim().split('\n')[0]).content as string;
    };
    assert.match(await content('with-model'), /^with-model · sonnet · tests/);
    assert.match(await content('no-model'), /^no-model · tests/);
    assert.match(await content('effort-only'), /^effort-only · tests/);
  },
);

test(
  'subagent-statusline.py clears a waiting row on every other state the ledger can write',
  { skip: !has('python3') },
  async () => {
    const home = tmp('substatus-states');
    const ledger = path.join(home, 'ledger.md');
    writeJson(path.join(home, 'config.json'), { board_ledger_file: ledger });
    const line = (state: string) =>
      ledgerLine(
        {
          v: 1,
          op: 'state',
          id: 'abcdef01:w',
          sid8: 'abcdef01',
          name: 'w',
          at: new Date().toISOString(),
          state,
        },
        { sid: 'abcdef01', name: 'w', state, notes: null } as unknown as LedgerAgent,
      ) + '\n';
    let extra = '';
    const rows = async (...states: string[]) => {
      writeFileSync(ledger, states.map(line).join('') + extra);
      const run = await runScript(
        '/usr/bin/env',
        ['python3', path.join(ROOT, 'extras/subagent-statusline.py')],
        { ONCE_UPON_HOME: home },
        JSON.stringify({
          id: 't1',
          name: 'x',
          description: 'x',
          status: 'running',
          session_id: 'abcdef01xyz',
        }),
      );
      assert.equal(run.code, 0, run.stderr);
      return run.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((row) => JSON.parse(row).id as string);
    };
    assert.deepEqual(await rows('waiting'), ['waiting:w']);
    extra = '- [deploying] sid:abcdef01 w main to live\n- [note] sid:abcdef01 w hi\n';
    assert.deepEqual(await rows('waiting'), ['waiting:w'], 'a [deploying] line is not a state');
    extra = '';
    const listed = /^LEDGER_STATES = \((.*)\)$/m.exec(
      readFileSync(path.join(ROOT, 'extras/subagent-statusline.py'), 'utf8'),
    );
    assert.deepEqual(
      [...(listed?.[1] ?? '').matchAll(/"(\w+)"/g)].map((one) => one[1]),
      [...OPEN_STATES, ...END_STATES],
      'the Python state list matches the contracts',
    );
    for (const state of [...OPEN_STATES, ...END_STATES].filter((one) => one !== 'waiting')) {
      assert.deepEqual(await rows('waiting', state), [], `a ${state} line clears the waiting row`);
    }
  },
);

test(
  'board-status.sh writes <home>/status/<sid>.json for each hook event, and nothing without a home or a good session id',
  { skip: !has('jq') },
  async () => {
    const script = path.join(ROOT, 'extras/hooks/board-status.sh');
    const home = tmp('board-status-hook');
    const sid = 'abc-123';
    const file = path.join(home, 'status', `${sid}.json`);
    const send = async (payload: Record<string, unknown>, dest = home) => {
      const run = await runScript(
        script,
        [],
        { ONCE_UPON_HOME: dest },
        JSON.stringify({ session_id: sid, ...payload }),
      );
      assert.equal(run.code, 0);
      assert.equal(run.stdout, '');
    };
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const stop = (last: string) =>
      send({ hook_event_name: 'Stop', last_assistant_message: `Done with the work.\n\n${last}\n` });

    await send({ hook_event_name: 'UserPromptSubmit' });
    assert.equal(read().state, 'working');
    assert.equal(read().session_id, sid);
    assert.ok(Math.abs(read().at - Date.now()) < 60_000, 'at is milliseconds');

    // Stop on a turn the user started: a question or a handoff line waits, anything else is done
    await stop('Want me to ship it?');
    assert.deepEqual(
      [read().state, read().detail, read().event],
      ['waiting', 'Want me to ship it?', 'Stop'],
    );
    for (const line of ['**Next: the PR text**', '> Queued: the story', '- still to do: docs']) {
      await send({ hook_event_name: 'UserPromptSubmit' });
      await stop(line);
      assert.equal(read().state, 'waiting', line);
    }
    await send({ hook_event_name: 'UserPromptSubmit' });
    await stop('Everything is pushed.');
    assert.deepEqual([read().state, read().detail], ['done', null]);
    await send({ hook_event_name: 'UserPromptSubmit' });
    await stop('Nextly, an ordinary line.');
    assert.equal(read().state, 'done', 'Next needs a word break');
    await send({ hook_event_name: 'UserPromptSubmit' });
    await send({ hook_event_name: 'Stop', last_assistant_message: '' });
    assert.equal(read().state, 'done', 'no reply text: done');

    // a turn another session started (no prompt hook before Stop) is never waiting
    await stop('Is that right?');
    assert.equal(read().state, 'done');

    // permission prompts, questions and notifications wait; PostToolUse clears only a wait
    await send({ hook_event_name: 'UserPromptSubmit' });
    await send({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    assert.equal(read().state, 'working');
    const before = read().at;
    await send({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    assert.deepEqual([read().state, read().detail], ['waiting', 'Needs your approval: Bash']);
    await send({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    assert.equal(read().state, 'working');
    assert.ok(read().at >= before);
    await send({
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Which branch?' }] },
    });
    assert.deepEqual([read().state, read().detail], ['waiting', 'Which branch?']);
    await send({ hook_event_name: 'UserPromptSubmit' });
    await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash' });
    assert.equal(read().state, 'working', 'another tool is not a wait');
    await send({
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      message: 'Claude needs your permission to use Bash',
    });
    assert.deepEqual(
      [read().state, read().detail],
      ['waiting', 'Claude needs your permission to use Bash'],
    );
    await send({ hook_event_name: 'UserPromptSubmit' });
    await send({ hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    assert.equal(read().state, 'working', 'an idle notification is not a wait');

    await send({ hook_event_name: 'SessionEnd' });
    assert.throws(() => readFileSync(file, 'utf8'));

    // no home, and a session id that is not safe as a file name: nothing written
    const none = path.join(tmp('board-status-none'), 'missing');
    await send({ hook_event_name: 'UserPromptSubmit' }, none);
    assert.throws(() => readFileSync(path.join(none, 'status', `${sid}.json`)));
    const bad = await runScript(
      script,
      [],
      { ONCE_UPON_HOME: home },
      JSON.stringify({ session_id: '../evil', hook_event_name: 'UserPromptSubmit' }),
    );
    assert.equal(bad.code, 0);
    assert.throws(() => readFileSync(path.join(home, 'evil.json')));
    assert.throws(() => readFileSync(path.join(home, 'status', '../evil.json')));
  },
);

test(
  'board-status.sh: a turn another session or a notification started is never waiting, and a Stop after a blocked Stop still judges the reply',
  { skip: !has('jq') },
  async () => {
    const script = path.join(ROOT, 'extras/hooks/board-status.sh');
    const home = tmp('board-status-peer');
    const sid = 'peer-123';
    const file = path.join(home, 'status', `${sid}.json`);
    const send = async (payload: Record<string, unknown>) => {
      const run = await runScript(
        script,
        [],
        { ONCE_UPON_HOME: home },
        JSON.stringify({ session_id: sid, ...payload }),
      );
      assert.equal(run.code, 0);
    };
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const prompt = (text: string) => send({ hook_event_name: 'UserPromptSubmit', prompt: text });
    const stop = (last: string, extra: Record<string, unknown> = {}) =>
      send({ hook_event_name: 'Stop', last_assistant_message: `Work.\n\n${last}\n`, ...extra });

    // every prompt a session did not get from you fires UserPromptSubmit too, and none of them can be waiting
    for (const text of [
      'Another Claude session sent a message\n<cross-session-message from="x">Is it ready?</cross-session-message>',
      '<cross-session-message from="x">hi</cross-session-message>',
      '<task-notification>\n<task-id>1</task-id></task-notification>',
      '  <agent-message>done</agent-message>',
      '<system-reminder>\nsomething</system-reminder>\nthe rest',
      '[Subagent hand-back] review-x finished',
      '[Cross-session idle notice] session x is idle',
    ]) {
      await prompt(text);
      await stop('Is that right?');
      assert.equal(read().state, 'done', text);
    }
    // a prompt wait in a peer turn is real, but the turn still ends done
    await prompt('<task-notification>x</task-notification>');
    await send({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    assert.equal(read().state, 'waiting');
    await send({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    await stop('Want me to ship it?');
    assert.equal(read().state, 'done', 'the peer turn stays a peer turn through an approval');

    // a typed prompt can wait, and so can a prompt that merely mentions a tag later in its text
    await prompt('please look at the <task-notification> handling');
    await stop('Want me to ship it?');
    assert.equal(read().state, 'waiting');

    // a Stop hook that blocks (stop_hook_active) continues the turn: the next Stop still judges the reply by who began it
    await prompt('go');
    await stop('Is that right?');
    await stop('Want me to ship it?', { stop_hook_active: true });
    assert.deepEqual([read().state, read().detail], ['waiting', 'Want me to ship it?']);
    await stop('All pushed.', { stop_hook_active: true });
    assert.equal(read().state, 'done');
    await prompt('<cross-session-message>x</cross-session-message>');
    await stop('Is that right?');
    await stop('Is that right?', { stop_hook_active: true });
    assert.equal(read().state, 'done', 'a blocked peer turn stays a peer turn');
  },
);

test(
  "board-status.sh on SessionEnd ends the session's open runs but an editor's, and no other session's",
  { skip: !has('jq') },
  async () => {
    const script = path.join(ROOT, 'extras/hooks/board-status.sh');
    const home = tmp('session-end-hook');
    const bin = tmp('session-end-bin');
    writeExecutable(path.join(bin, 'once-upon'), `exec "${process.execPath}" "${CLI_BIN}" "$@"`);
    const env = { ONCE_UPON_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const registry = new AgentRegistry(home);
    registry.start({ name: 'ou-a', sid: 'abcdef01', kind: 'author', task: 'x' });
    registry.start({ name: 'ed', sid: 'abcdef01', kind: 'editor', task: 'x' });
    registry.start({ name: 'ou-b', sid: '12345678', kind: 'author', task: 'x' });
    const input = JSON.stringify({
      hook_event_name: 'SessionEnd',
      session_id: 'abcdef01-1111-4222-8333-444444444444',
    });
    const run = await runScript(script, [], env, input);
    assert.equal(run.code, 0);
    assert.deepEqual(
      registry.agents().map((one) => [one.name, one.state]),
      [
        ['ou-a', 'stopped'],
        ['ed', 'running'],
        ['ou-b', 'running'],
      ],
    );
  },
);

test(
  'auto-finish-run.sh logs every stop, ends the run of a subagent that stopped with it running, and does nothing else',
  { skip: !has('python3') },
  async () => {
    const hook = path.join(ROOT, 'extras/hooks/auto-finish-run.sh');
    const home = tmp('auto-finish-hook');
    // the real CLI, on a PATH of its own, against the temp home
    const bin = tmp('auto-finish-bin');
    writeExecutable(path.join(bin, 'once-upon'), `exec "${process.execPath}" "${CLI_BIN}" "$@"`);
    const env = { ONCE_UPON_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const session = 'abcdef01-1111-4222-8333-444444444444';
    const folder = path.join(tmp('auto-finish-projects'), 'proj', session, 'subagents');
    mkdirSync(folder, { recursive: true });
    const stopped = (id: string, meta: Record<string, unknown> | null) => {
      const transcript = path.join(folder, `agent-${id}.jsonl`);
      writeFileSync(transcript, '');
      if (meta) {
        writeJson(path.join(folder, `agent-${id}.meta.json`), meta);
      }
      return JSON.stringify({
        session_id: session,
        hook_event_name: 'SubagentStop',
        agent_id: id,
        agent_transcript_path: transcript,
        last_assistant_message: 'done',
      });
    };
    const registry = new AgentRegistry(home);
    registry.start({ name: 'ou-run', sid: 'abcdef01', kind: 'author', task: 'x' });
    registry.start({ name: 'ou-other', sid: 'abcdef01', kind: 'author', task: 'x' });
    const log = () => readFileSync(path.join(home, 'logs/subagent-stop.jsonl'), 'utf8');
    // a stop with no meta file, garbage and empty input: exit 0, silent, nothing finished (garbage is still logged)
    for (const input of [stopped('none', null), 'not json', '']) {
      const run = await runScript(hook, [], env, input);
      assert.equal(run.code, 0, input);
      assert.equal(run.stdout + run.stderr, '');
    }
    assert.deepEqual(
      registry.agents().map((one) => one.state),
      ['running', 'running'],
    );
    // a stop that is only a turn end (the meta has no finished: true) finishes nothing, but is logged
    const turn = await runScript(hook, [], env, stopped('t1', { description: 'ou-run: build it' }));
    assert.equal(turn.code, 0);
    assert.equal(registry.agents()[0].state, 'running');
    const notYet = await runScript(
      hook,
      [],
      env,
      stopped('t2', { description: 'ou-run: build it', finished: false }),
    );
    assert.equal(notYet.code, 0);
    assert.equal(registry.agents()[0].state, 'running');
    const good = stopped('a1', { description: 'ou-run: build it', finished: true });
    const run = await runScript(hook, [], env, good);
    assert.equal(run.code, 0);
    assert.equal(run.stdout + run.stderr, '');
    assert.deepEqual(
      registry.agents().map((one) => [one.name, one.state, one.outcome]),
      [
        ['ou-run', 'failed', 'stopped without agent finish'],
        ['ou-other', 'running', null],
      ],
    );
    assert.ok(log().includes(JSON.parse(good).agent_transcript_path));
    assert.equal(log().trim().split('\n').length, 6, 'every stop is one line of the log');
    // no CLI to call: still silent, still exit 0
    const noCli = await runScript(
      hook,
      [],
      { ONCE_UPON_HOME: home, PATH: '/usr/bin:/bin' },
      stopped('a2', { description: 'ou-other: x', finished: true }),
    );
    assert.equal(noCli.code, 0);
    assert.equal(registry.agents()[1].state, 'running');
    // no home: nothing is written
    const none = path.join(tmp('auto-finish-none'), 'missing');
    const away = await runScript(hook, [], { ONCE_UPON_HOME: none, PATH: env.PATH }, good);
    assert.equal(away.code, 0);
    assert.throws(() => readFileSync(path.join(none, 'logs/subagent-stop.jsonl')));
  },
);

test('the scripts and extras name no personal path', () => {
  const files = [
    'scripts/link-skills.sh',
    'extras/subagent-statusline.py',
    'extras/statusline-snippet.sh',
    'extras/hooks/require-beats.sh',
    'extras/hooks/auto-finish-run.sh',
    'extras/hooks/board-status.sh',
  ];
  for (const rel of files) {
    const text = readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /Configuration|ClariFi|\/Users\/|OneDrive|\.larmor|Eric/, rel);
  }
});

test('board-loop-stats.mjs counts each build once (stamped lines only) and skips the "no stage over" text', async () => {
  const dir = tmp('loop-stats');
  const log = path.join(dir, 'bridge.log');
  const old =
    'board build 1000 ms (collectWorks 900); event loop max 400 ms, p99 400 ms since the last build; load 1.00';
  const fresh =
    'board build 2000 ms (collectWorks 1500 (1200 busy), readLive 60 (10 busy), buildCards_w 400 (300 busy)); event loop max 800 ms, p99 800 ms, p90 90 ms since the last build; load 1.00';
  const quick =
    'board build 5 ms (no stage over 10 ms); event loop max 1 ms, p99 1 ms, p90 1 ms since the last build; load 1.00';
  const lines = [
    `once-upon bridge: ${old}`,
    `2026-11-29T10:00:00.000Z ${old}`,
    `once-upon bridge: ${fresh}`,
    `2026-11-30T10:00:00.000Z ${fresh}`,
    `once-upon bridge: ${quick}`,
    `2026-11-30T11:00:00.000Z ${quick}`,
  ];
  writeFileSync(log, `${lines.join('\n')}\n`);
  const run = await runScript(
    process.execPath,
    [path.join(ROOT, 'scripts/board-loop-stats.mjs'), log],
    {},
  );
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /^builds 3$/m);
  assert.match(run.stdout, /collectWorks: 2\.4 \| 1\.2 \(1\) \| 2$/m);
  assert.match(run.stdout, /readLive: 0\.1 \| 0\.0 \(1\) \| 1$/m);
  assert.match(
    run.stdout,
    /buildCards_w: 0\.4 \| 0\.3 \(1\) \| 1$/m,
    'a worker stage (_w suffix) is its own row',
  );
  assert.doesNotMatch(run.stdout, /over/);
  const since = await runScript(
    process.execPath,
    [path.join(ROOT, 'scripts/board-loop-stats.mjs'), log, '--since', '2026-11-30T00:00:00Z'],
    {},
  );
  assert.match(since.stdout, /^builds 2 since /m);
});

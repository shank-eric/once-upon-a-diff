/**
 * Why a process: the CLI's verbs are tested in packages/server/cli/test by `runCommand`, in-process. This is the one test
 * that spawns the real `once-upon` and checks the process path (an error line, the usage, the exit code) and that
 * `runCommand` answers as the spawned CLI does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runCli, tmp, writeJson } from './helpers.ts';
import { runCommand } from '@once-upon-a-diff/cli/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

function world() {
  const home = tmp('process-home');
  writeJson(path.join(home, 'config.json'), {});
  new AgentRegistry(home, { ledger: null, progress: null }).start({
    name: 'ou-a',
    sid: 'abcdef01',
    kind: 'author',
    task: 'x',
  });
  return home;
}

test('a verb that fails prints `once-upon: <message>` on stderr and exits 1; an unknown command prints the usage and exits 1', async () => {
  const home = world();
  const failed = await runCli(home, ['agent', 'ack', 'ou-ghost']);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /^once-upon: /);
  assert.equal(failed.stdout, '');
  const unknown = await runCli(home, ['no-such-command']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /once-upon agent list/);
});

test('runCommand answers as the spawned CLI does: the same code, stdout and stderr for a listing, a failure and an unknown command', async () => {
  const home = world();
  for (const args of [
    ['agent', 'list', '--json'],
    ['agent', 'ack', 'ou-ghost'],
    ['no-such-command'],
  ]) {
    const spawned = await runCli(home, args);
    const inProcess = await runCommand(args, { home });
    assert.deepEqual(
      inProcess,
      { code: spawned.code, stdout: spawned.stdout, stderr: spawned.stderr },
      args.join(' '),
    );
  }
});

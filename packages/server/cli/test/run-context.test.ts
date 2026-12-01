/** `runCommand` isolates a call's output, working folder and stdin: nothing reaches the test runner's own streams or cwd. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { localRepo } from '@once-upon-a-diff/test-kit/git';
import { runVerb, tmp } from './helpers.ts';

test('story brief and deploy print through the run: result.stdout holds them', async () => {
  const home = tmp('ctx-home');
  const { repo, base } = localRepo();
  const brief = await runVerb(home, [
    ...['story', 'brief', '--dir', tmp('ctx-scratch'), '--repo', repo, '--base', base],
    ...['--head', 'HEAD', '--no-bridge'],
  ]);
  assert.equal(brief.code, 0, brief.stderr);
  assert.ok(brief.stdout.length > 0);
  const deploy = await runVerb(home, ['deploy', 'ctx-run', 'true']);
  assert.match(deploy.stdout, /^ok .*deploy-ctx-run-.*\.log\n$/);
});

test('a bare PR number resolves in the run cwd, not the runner checkout', async () => {
  const home = tmp('ctx-home');
  const repo = tmp('ctx-repo');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  const asked = await runVerb(home, ['ask', '--story', '7', '--text', 'q'], {}, repo);
  assert.match(asked.stderr, /acme-widgets-7/);
});

test('--body-file - reads the run stdin, and a relative file the run cwd', async () => {
  const home = tmp('ctx-home');
  const args = ['comment', '--story', 'nope', '--chapter', '1'];
  const piped = await runVerb(home, [...args, '--body-file', '-'], {}, undefined, 'hello');
  assert.match(piped.stderr, /no story nope/);
  const cwd = tmp('ctx-cwd');
  writeFileSync(path.join(cwd, 'body.md'), 'from a file');
  const filed = await runVerb(home, [...args, '--body-file', 'body.md'], {}, cwd);
  assert.match(filed.stderr, /no story nope/);
});

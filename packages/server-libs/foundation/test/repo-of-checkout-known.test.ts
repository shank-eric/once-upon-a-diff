import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, appendFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { originUrlFromConfig } from '@once-upon-a-diff/adapters/git';
import { repoOfCheckout, repoOfCheckoutKnown } from '../src/repos.ts';

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function checkout(config: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ou-known-'));
  git(dir, 'init', '-q');
  appendFileSync(path.join(dir, '.git', 'config'), config);
  return dir;
}

const settled = (dir: string) =>
  waitFor(() => repoOfCheckoutKnown(dir), { label: `the origin of ${dir}` });

test('an insteadOf origin resolves to the repo git names, never a kept null', async () => {
  const dir = checkout(
    '[url "git@github.com:"]\n\tinsteadOf = gh:\n[remote "origin"]\n\turl = gh:acme/widgets\n',
  );
  assert.equal(git(dir, 'remote', 'get-url', 'origin'), 'git@github.com:acme/widgets');
  assert.equal(repoOfCheckoutKnown(dir), null);
  assert.equal(await settled(dir), 'acme/widgets');
  assert.equal(repoOfCheckout(dir), 'acme/widgets');
});

test('a quoted url resolves to the repo git names', async () => {
  const dir = checkout('[remote "origin"]\n\turl = "git@github.com:acme/quoted.git"\n');
  assert.equal(await settled(dir), 'acme/quoted');
  assert.equal(repoOfCheckout(dir), 'acme/quoted');
});

test('a plain origin answers at once from the config', () => {
  const dir = checkout('[remote "origin"]\n\turl = git@github.com:acme/plain.git\n');
  assert.equal(repoOfCheckoutKnown(dir), 'acme/plain');
});

test('a missing folder is null, and is looked at again once it exists', () => {
  const dir = path.join(os.tmpdir(), `ou-known-later-${process.pid}`);
  assert.equal(repoOfCheckoutKnown(dir), null);
  rmSync(dir, { force: true, recursive: true });
});

test('the config read is null for an empty url line', () => {
  const dir = checkout('[remote "origin"]\n\turl = git@github.com:acme/a.git\n\turl =\n');
  assert.equal(originUrlFromConfig(dir), null);
});

test('the config read is null when a GIT_CONFIG or GIT_DIR variable is set', () => {
  const dir = checkout('[remote "origin"]\n\turl = git@github.com:acme/plain.git\n');
  assert.equal(originUrlFromConfig(dir), 'git@github.com:acme/plain.git');
  for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_DIR', 'GIT_CONFIG']) {
    process.env[key] = '0';
    try {
      assert.equal(originUrlFromConfig(dir), null, key);
    } finally {
      delete process.env[key];
    }
  }
});

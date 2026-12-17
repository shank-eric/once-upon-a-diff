import { test } from 'node:test';
import '@once-upon-a-diff/test-kit/tmp-root';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storyRepo } from '../src/meta.ts';
import type { StoryMeta } from '../src/types.ts';

test('a CLI storyRepo finds the repo when the config fast path cannot read it (an include)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ou-story-repo-'));
  execFileSync('git', ['-C', dir, 'init', '-q']);
  writeFileSync(
    path.join(dir, 'extra.cfg'),
    '[remote "origin"]\n\turl = git@github.com:acme/included.git\n',
  );
  appendFileSync(
    path.join(dir, '.git', 'config'),
    `[include]\n\tpath = ${path.join(dir, 'extra.cfg')}\n`,
  );
  const meta = { kind: 'local', repo_path: dir } as unknown as StoryMeta;
  assert.equal(storyRepo(meta), 'acme/included');
});

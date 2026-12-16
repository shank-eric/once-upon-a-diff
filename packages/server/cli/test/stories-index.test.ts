/* `once-upon stories index ID DIR`: runVerb, a temp home, no spawn. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';

function story(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), { kind: 'local' });
}

test('stories index records a story folder and refuses what is not one', async () => {
  const home = tmp('stories-index-home');
  const dir = path.join(home, 'kept-stories', 'local-a');
  story(dir);
  const done = await runVerb(home, ['stories', 'index', 'local-a', dir]);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(JSON.parse(readFileSync(path.join(home, 'stories.json'), 'utf8'))['local-a'], dir);
  for (const args of [
    ['index', 'local-b', path.join(home, 'local-b')],
    ['index', 'local-a', path.join(home, 'kept-stories', 'local-x')],
    ['index', 'state', dir],
    ['index'],
    ['other', 'local-a', dir],
  ]) {
    const refused = await runVerb(home, ['stories', ...args]);
    assert.equal(refused.code, 1, args.join(' '));
  }
});

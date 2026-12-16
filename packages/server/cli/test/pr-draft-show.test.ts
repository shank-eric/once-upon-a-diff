import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { indexStory } from '@once-upon-a-diff/stories/placement';

function localStory(home: string) {
  writeJson(path.join(home, 'story-x', 'meta.json'), {
    kind: 'local',
    repo_path: '/work/widgets',
    repo_name: 'widgets',
    base: 'origin/main',
    head: 'HEAD',
    branch: 'feat/x',
    title: 'Local x',
    built_at: new Date().toISOString(),
  });
  writeJson(path.join(home, 'story-x', 'chapters.json'), { title: 'X', chapters: [] });
  indexStory(home, 'story-x', path.join(home, 'story-x'));
}

const stateDir = (home: string) => path.join(home, 'state', 'story-x');

function snapshot(home: string) {
  const dir = stateDir(home);
  return readdirSync(dir).map((name) => {
    const file = path.join(dir, name);
    return [name, readFileSync(file, 'utf8'), statSync(file).mtimeMs];
  });
}

test('pr-draft --show prints the saved title or body exactly, and writes nothing', async () => {
  const home = tmp('home');
  localStory(home);
  const saved = await runVerb(home, [
    'pr-draft',
    '--story',
    'story-x',
    '--title',
    'Fix the tab bounce',
    '--body',
    '## Summary\n\nTabs stay put.',
  ]);
  assert.equal(saved.code, 0, saved.stderr);
  const before = snapshot(home);

  const body = await runVerb(home, ['pr-draft', '--story', 'story-x', '--show', '--body']);
  assert.equal(body.code, 0, body.stderr);
  assert.equal(body.stdout, '## Summary\n\nTabs stay put.');
  const title = await runVerb(home, ['pr-draft', '--story', 'story-x', '--show', '--title']);
  assert.equal(title.stdout, 'Fix the tab bounce');
  const both = await runVerb(home, ['pr-draft', '--story', 'story-x', '--show']);
  assert.equal(both.stdout, 'Fix the tab bounce\n\n## Summary\n\nTabs stay put.\n');

  assert.deepEqual(snapshot(home), before);
});

test('pr-draft --show with no draft fails with nothing on stdout, and never writes', async () => {
  const home = tmp('home');
  localStory(home);
  const shown = await runVerb(home, ['pr-draft', '--story', 'story-x', '--show', '--body']);
  assert.notEqual(shown.code, 0);
  assert.equal(shown.stdout, '');
  assert.match(shown.stderr, /no PR text for story-x/);
  assert.equal(readdirSync(home).includes('state'), false);
});

test('pr-draft --show refuses values to write, and both selectors together', async () => {
  const home = tmp('home');
  localStory(home);
  for (const extra of [
    ['--title', 'T'],
    ['--body', 'B'],
    ['--base', 'main'],
    ['--title', '--body'],
  ]) {
    const shown = await runVerb(home, ['pr-draft', '--story', 'story-x', '--show', ...extra]);
    assert.notEqual(shown.code, 0, extra.join(' '));
    assert.equal(shown.stdout, '');
    assert.match(shown.stderr, /usage: once-upon pr-draft --story ID --show/);
  }
});

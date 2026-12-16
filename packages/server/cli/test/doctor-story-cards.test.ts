// `once-upon doctor --story-cards` prints every link `doctor --fix` would make and every story it leaves alone, and writes nothing.
// A temp home, no process spawned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';

const storyIn = (home: string, id: string, branch: string) => {
  writeJson(path.join(home, id, 'chapters.json'), { title: 't', chapters: [] });
  const file = path.join(home, id, 'meta.json');
  writeJson(file, {
    kind: 'local',
    repo_path: '/gone',
    repo: 'acme/widgets',
    base: 'main',
    head: 'HEAD',
    branch,
  });
  indexStory(home, id, path.join(home, id));
  return file;
};

test('doctor --story-cards lists each link with its step and each story left alone with why, read-only', async () => {
  const home = tmp('story-cards-verb');
  const card = new BacklogStore(home).add({
    title: 'A',
    repo: 'acme/widgets',
    branch: 'feat/a',
    story: 'local-a',
  });
  const file = storyIn(home, 'local-a', 'feat/a');
  storyIn(home, 'local-q', 'feat/q');
  const before = readFileSync(file, 'utf8');
  const done = await runVerb(home, ['doctor', '--story-cards']);
  assert.equal(done.code, 0);
  assert.equal(
    done.stdout.trim(),
    [
      `link   local-a -> ${card.id} (named: its one card names it)`,
      "alone  local-q (no card's story slot names it)",
    ].join('\n'),
  );
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.ok(!existsSync(path.join(home, 'story-card.migration.json')));
});

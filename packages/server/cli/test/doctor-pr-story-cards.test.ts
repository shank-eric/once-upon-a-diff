// `once-upon doctor --pr-story-cards` prints each link `doctor --fix` would make into a PR story and writes nothing; the undo flag takes
// back what `--fix` wrote. A temp home, no process spawned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { indexStory } from '@once-upon-a-diff/stories/placement';

test('doctor --pr-story-cards lists the links read-only, and --undo-pr-story-cards has nothing to take back', async () => {
  const home = tmp('pr-story-cards-verb');
  const card = new BacklogStore(home).add({ title: 'A', repo: 'acme/widgets', pr: 7 });
  const file = path.join(home, 'acme-widgets-7', 'meta.json');
  writeJson(path.join(home, 'acme-widgets-7', 'chapters.json'), { title: 't', chapters: [] });
  writeJson(file, { kind: 'github', repo: 'acme/widgets', number: 7 });
  indexStory(home, 'acme-widgets-7', path.dirname(file));
  const before = readFileSync(file, 'utf8');
  const done = await runVerb(home, ['doctor', '--pr-story-cards']);
  assert.equal(done.code, 0);
  assert.equal(
    done.stdout.trim(),
    `link   acme-widgets-7 -> ${card.id} (pr: the one card that holds its PR)`,
  );
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.ok(!existsSync(path.join(home, 'pr-story-card.migration.json')));
  const undone = await runVerb(home, ['doctor', '--undo-pr-story-cards']);
  assert.equal(undone.stdout.trim(), '0 PR stories no longer name a card');
});

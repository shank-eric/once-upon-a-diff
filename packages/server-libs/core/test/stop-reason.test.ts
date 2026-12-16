import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { forgetTips } from '@once-upon-a-diff/stories/story-state';
import { stopReason } from '../src/features/listeners/auto-stop.ts';

/** A local story whose approval names the repo's HEAD, with meta.json still naming it after the branch moves. */
function approvedStory() {
  const { repo } = localRepo();
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  const home = tmp('stop-reason');
  const dir = path.join(home, 's1');
  writeJson(path.join(dir, 'chapters.json'), { title: 't', chapters: [] });
  writeJson(path.join(dir, 'meta.json'), { head_oid: head, head: 'HEAD', repo_path: repo });
  indexStory(home, 's1', dir);
  writeJson(path.join(home, 'state', 's1', 'review.json'), {
    approval: { at: new Date().toISOString(), head_oid: head, base_oid: null },
  });
  return { stories: new StoryStore({ home }), repo, head };
}

test('a story listener stops on an approval of the branch tip, and not on one of a commit the branch has left', () => {
  forgetTips();
  const { stories, repo, head } = approvedStory();
  assert.equal(stopReason({ stories, story: 's1' }), 'the story is approved');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'new work');
  forgetTips();
  assert.equal(
    stopReason({ stories, story: 's1' }),
    null,
    `the approval of ${head.slice(0, 7)} no longer counts`,
  );
});

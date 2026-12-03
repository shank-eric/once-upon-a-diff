import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forceLeaseLine } from '../src/git-lines.ts';

const old = 'a'.repeat(40);
const next = 'b'.repeat(40);

test('forceLeaseLine: the exact line for a diverged branch', () => {
  assert.equal(
    forceLeaseLine({
      branch: 'dependabot/npm_and_yarn/cypress-16',
      expectedSha: old,
      headSha: next,
    }),
    `git push --force-with-lease=dependabot/npm_and_yarn/cypress-16:${old} origin ${next}:refs/heads/dependabot/npm_and_yarn/cypress-16`,
  );
});

test('forceLeaseLine: refuses parts that could carry shell text', () => {
  for (const branch of ['x; rm -rf /', 'a b', '-f', 'a$(x)', '`x`', "a'b", 'a..b', '']) {
    assert.equal(forceLeaseLine({ branch, expectedSha: old, headSha: next }), null, branch);
  }
  assert.equal(forceLeaseLine({ branch: 'x', expectedSha: 'zz', headSha: next }), null);
  assert.equal(forceLeaseLine({ branch: 'x', expectedSha: old, headSha: `${next};x` }), null);
});

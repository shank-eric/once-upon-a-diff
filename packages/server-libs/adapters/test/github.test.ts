import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { ghApiJson, ghGraphql, githubHost, isGone, runGh } from '../src/github/index.ts';

/** A fake gh that prints this shell body's output (its arguments are "$*"). */
function fakeGh(body: string): string {
  const file = path.join(tmp('fake-gh'), 'gh');
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

async function withGh<T>(binary: string, run: () => Promise<T>): Promise<T> {
  const was = process.env.ONCE_UPON_GH;
  try {
    process.env.ONCE_UPON_GH = binary;
    return await run();
  } finally {
    if (was === undefined) {
      delete process.env.ONCE_UPON_GH;
    } else {
      process.env.ONCE_UPON_GH = was;
    }
  }
}

test('runGh: stdout on success, the first line of stderr on failure', async () => {
  await withGh('/bin/echo', async () => {
    assert.equal((await runGh(['api', 'user'])).trim(), 'api user');
  });
  await withGh('/bin/sh', async () => {
    await assert.rejects(
      runGh(['-c', 'echo first >&2; echo second >&2; exit 1']),
      /^Error: first$/,
    );
  });
});

test('ghApiJson and ghGraphql build the gh api arguments (numbers as -F, strings as -f) and parse the answer', async () => {
  // the arguments come back as one JSON string
  await withGh(fakeGh(`printf '"%s"' "$*"`), async () => {
    assert.equal(await ghApiJson('user'), 'api user');
    assert.deepEqual(await ghApiJson('repos/o/r/pulls', { paginate: true }), [
      'api repos/o/r/pulls --paginate',
    ]);
    assert.equal(
      await ghGraphql('query { a }', { owner: 'o', pr: 7 }),
      'api graphql -f query=query { a } -f owner=o -F pr=7',
    );
  });
});

test('ghApiJson with paginate joins the pages; text that is not JSON is refused', async () => {
  await withGh(fakeGh(`printf '[1,2]\\n[3]\\n'`), async () => {
    assert.deepEqual(await ghApiJson('items', { paginate: true }), [1, 2, 3]);
  });
  await withGh(fakeGh('echo not json'), async () => {
    await assert.rejects(ghApiJson('user'), /isn't JSON/);
  });
});

// ---------- the domain calls: the arguments gh gets, and our own types back

type Answer = unknown | { fail: string };

/**
 * A fake gh for the domain calls: logs each call's arguments (space-joined, query text and all) and answers with the
 * first of these whose key the call contains, `{ fail }` meaning it exits 1 with that text.
 */
function hostWith(answers: [string, Answer][]) {
  const dir = tmp('fake-gh-host');
  const log = path.join(dir, 'log');
  const file = path.join(dir, 'gh.mjs');
  writeFileSync(
    file,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const call = process.argv.slice(2).join(' ');
appendFileSync(${JSON.stringify(log)}, JSON.stringify(call) + '\\n');
const answers = ${JSON.stringify(answers)};
const hit = answers.find(([key]) => call.includes(key));
if (hit && hit[1] && typeof hit[1] === 'object' && 'fail' in hit[1]) {
  process.stderr.write(hit[1].fail + '\\n');
  process.exit(1);
}
process.stdout.write(JSON.stringify(hit ? hit[1] : null));
`,
  );
  chmodSync(file, 0o755);
  return {
    host: githubHost(() => process.env),
    gh: file,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string)
        : [],
  };
}

test('compare reads the status, how far ahead, and the files in our own words', async () => {
  const fake = hostWith([
    [
      'compare/a...b',
      {
        status: 'diverged',
        ahead_by: 2,
        files: [
          { filename: 'new.ts', status: 'added', patch: '@@ -0,0 +1 @@\n+x' },
          { filename: 'gone.ts', status: 'removed' },
          { filename: 'now.ts', previous_filename: 'was.ts', status: 'renamed' },
          { filename: 'same.ts', status: 'modified' },
        ],
      },
    ],
    ['compare/c...d', { status: 'ahead', commits: [{}, {}, {}] }],
    ['compare/e...f', { status: 'weird' }],
  ]);
  await withGh(fake.gh, async () => {
    assert.deepEqual(await fake.host.compare('o/r', 'a', 'b'), {
      status: 'diverged',
      ahead: 2,
      files: [
        { path: 'new.ts', change: 'created', patch: '@@ -0,0 +1 @@\n+x' },
        { path: 'gone.ts', change: 'deleted' },
        { path: 'now.ts', previousPath: 'was.ts', change: 'renamed' },
        { path: 'same.ts', change: 'modified' },
      ],
    });
    assert.deepEqual(await fake.host.compare('o/r', 'c', 'd'), {
      status: 'ahead',
      ahead: 3,
      files: [],
    });
    assert.deepEqual(await fake.host.compare('o/r', 'e', 'f'), {
      status: 'unknown',
      ahead: null,
      files: [],
    });
    assert.deepEqual(fake.calls(), [
      'api repos/o/r/compare/a...b',
      'api repos/o/r/compare/c...d',
      'api repos/o/r/compare/e...f',
    ]);
  });
});

test('viewer, prHeadSha and prHeadBranch read one PR or user answer each', async () => {
  const fake = hostWith([
    ['api user', { login: 'me' }],
    ['pulls/7', { head: { sha: 'abc', ref: 'feature' } }],
    ['pulls/8', { head: {} }],
  ]);
  await withGh(fake.gh, async () => {
    assert.equal(await fake.host.viewer(), 'me');
    assert.equal(await fake.host.prHeadSha('o/r', 7), 'abc');
    assert.equal(await fake.host.prHeadBranch('o/r', 7), 'feature');
    assert.equal(await fake.host.prHeadBranch('o/r', 8), null);
  });
  const none = hostWith([['api user', {}]]);
  await withGh(none.gh, async () => assert.equal(await none.host.viewer(), null));
});

test('requiredApprovals is the strictest pull-request rule, null when there is none or the answer is not a list', async () => {
  const fake = hostWith([
    [
      'rules/branches/main%2Fx',
      [
        { type: 'pull_request', parameters: { required_approving_review_count: 1 } },
        { type: 'deletion' },
        { type: 'pull_request', parameters: { required_approving_review_count: 3 } },
      ],
    ],
    ['rules/branches/dev', [{ type: 'deletion' }]],
    ['rules/branches/odd', { message: 'Not Found' }],
    ['rules/branches/denied', { fail: 'HTTP 403' }],
  ]);
  await withGh(fake.gh, async () => {
    assert.equal(await fake.host.requiredApprovals('o/r', 'main/x'), 3);
    assert.equal(await fake.host.requiredApprovals('o/r', 'dev'), null);
    assert.equal(await fake.host.requiredApprovals('o/r', 'odd'), null);
    await assert.rejects(fake.host.requiredApprovals('o/r', 'denied'), /HTTP 403/);
    assert.equal(fake.calls()[0], 'api repos/o/r/rules/branches/main%2Fx?per_page=100');
  });
});

test('reviewerComments keeps only the login’s own: posted, general, and its pending review with its body', async () => {
  const fake = hostWith([
    [
      'pulls/7/comments?',
      [
        {
          user: { login: 'me' },
          path: 'a.ts',
          line: null,
          original_line: 4,
          body: 'old',
          html_url: 'u1',
        },
        { user: { login: 'other' }, path: 'a.ts', line: 1, body: 'theirs', html_url: 'u2' },
      ],
    ],
    [
      'pulls/7/reviews?',
      [
        { id: 55, user: { login: 'me' }, state: 'PENDING', body: 'overall', html_url: 'u3' },
        { id: 56, user: { login: 'me' }, state: 'APPROVED', body: 'ship it', html_url: 'u4' },
        { id: 57, user: { login: 'other' }, state: 'APPROVED', body: 'x' },
      ],
    ],
    [
      'pulls/7/reviews/55/comments',
      [{ path: 'b.ts', line: 9, body: 'draft', html_url: 'ignored' }],
    ],
    ['issues/7/comments', [{ user: { login: 'me' }, body: 'general', html_url: 'u5' }]],
  ]);
  await withGh(fake.gh, async () => {
    assert.deepEqual(await fake.host.reviewerComments('o/r', 7, 'me'), [
      { state: 'posted', path: 'a.ts', line: 4, body: 'old', url: 'u1' },
      { state: 'posted', path: null, line: 0, body: 'general', url: 'u5' },
      { state: 'pending', path: 'b.ts', line: 9, body: 'draft', url: 'u3' },
      { state: 'pending', path: null, line: 0, body: 'overall', url: 'u3' },
      { state: 'posted', path: null, line: 0, body: 'ship it', url: 'u4' },
    ]);
    assert.deepEqual(await fake.host.reviewerComments('o/r', 7, null), []);
  });
});

const PULL = {
  number: 7,
  url: 'https://example.test/7',
  title: 'T',
  author: { login: 'me', __typename: 'User' },
  merged: false,
  mergedAt: null,
  closedAt: null,
  state: 'OPEN',
  isDraft: true,
  headRefName: 'feature',
  headRef: { id: 'x' },
  mergeStateStatus: 'HAS_HOOKS',
  baseRefName: 'main',
  reviewDecision: 'CHANGES_REQUESTED',
  baseRef: {
    branchProtectionRule: { requiredApprovingReviewCount: 1 },
    refUpdateRule: { requiredApprovingReviewCount: 2 },
  },
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'rev' } }, { requestedReviewer: null }] },
  latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', author: { login: 'a' } }] },
  reviews: {
    nodes: [
      {
        state: 'COMMENTED',
        body: 'hi',
        submittedAt: 't1',
        author: { login: 'bot', __typename: 'Bot' },
      },
      { state: 'DISMISSED', author: null },
    ],
  },
  reviewThreads: {
    nodes: [
      {
        isResolved: false,
        opener: { nodes: [{ createdAt: 't2', body: 'q', author: { login: 'a' } }] },
        comments: { nodes: [{ createdAt: 't3', body: 'r', author: { login: 'me' } }] },
      },
    ],
  },
  comments: { nodes: [{ createdAt: 't4', author: { login: 'c' } }] },
  commits: {
    nodes: [
      {
        commit: {
          committedDate: 't5',
          author: { user: { login: 'me' } },
          statusCheckRollup: { state: 'EXPECTED' },
        },
      },
    ],
  },
  files: {
    totalCount: 3,
    pageInfo: { hasNextPage: true, endCursor: 'cur' },
    nodes: [{ viewerViewedState: 'VIEWED' }, { viewerViewedState: 'UNVIEWED' }],
  },
};

test('pullPage maps a PR into our own snapshot and counts the viewed files on its page', async () => {
  const fake = hostWith([
    ['pr=7', { data: { viewer: { login: 'me' }, repository: { pullRequest: PULL } } }],
  ]);
  await withGh(fake.gh, async () => {
    const page = await fake.host.pullPage('o/r', 7, 'prev');
    assert.deepEqual(page.files, { total: 3, viewed: 1, next: 'cur' });
    assert.equal(page.viewer, 'me');
    assert.deepEqual(page.pull, {
      number: 7,
      url: 'https://example.test/7',
      title: 'T',
      author: { login: 'me', bot: false },
      state: 'open',
      draft: true,
      headBranch: 'feature',
      headBranchExists: true,
      baseBranch: 'main',
      mergedAt: null,
      closedAt: null,
      mergeState: 'has_hooks',
      decision: null,
      requiredByProtection: 2,
      requestedReviewers: ['rev'],
      standingReviews: [{ verdict: 'approved', author: { login: 'a', bot: false } }],
      reviews: [
        { verdict: 'commented', body: 'hi', at: 't1', author: { login: 'bot', bot: true } },
        { verdict: 'other', author: null },
      ],
      threads: [
        {
          resolved: false,
          opener: { at: 't2', body: 'q', author: { login: 'a', bot: false } },
          comments: [{ at: 't3', body: 'r', author: { login: 'me', bot: false } }],
        },
      ],
      comments: [{ at: 't4', author: { login: 'c', bot: false } }],
      lastCommit: { at: 't5', authorLogin: 'me', checks: 'pending' },
    });
    const call = fake.calls()[0];
    assert.match(call, /^api graphql -f query=/);
    assert.match(call, / -f owner=o -f name=r -F pr=7 -f after=prev$/);
  });
});

test('pullPage maps a sparse PR, and refuses an answer with errors or no PR', async () => {
  const sparse = {
    merged: true,
    state: 'MERGED',
    headRef: null,
    reviews: { nodes: [] },
    files: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  };
  const fake = hostWith([
    ['pr=1', { data: { viewer: { login: 'me' }, repository: { pullRequest: sparse } } }],
    ['pr=2', { errors: [{ message: 'first' }, { message: 'second' }] }],
    ['pr=3', { data: { viewer: { login: 'me' }, repository: { pullRequest: null } } }],
  ]);
  await withGh(fake.gh, async () => {
    const { pull, files } = await fake.host.pullPage('o/r', 1);
    assert.deepEqual(files, { total: 0, viewed: 0, next: null });
    assert.deepEqual(pull, {
      number: null,
      url: null,
      title: null,
      author: null,
      state: 'merged',
      draft: false,
      headBranch: null,
      headBranchExists: false,
      baseBranch: null,
      mergedAt: null,
      closedAt: null,
      mergeState: 'unknown',
      decision: null,
      requiredByProtection: null,
      requestedReviewers: [],
      standingReviews: [],
      reviews: [],
      threads: [],
      comments: [],
    });
    await assert.rejects(fake.host.pullPage('o/r', 2), /^Error: first; second$/);
    await assert.rejects(
      fake.host.pullPage('o/r', 3),
      (error) => isGone(error) && /no such PR/.test(String(error)),
    );
  });
});

test('requestedPulls lists review requests first, each PR once', async () => {
  const node = (number: number, repo = 'o/r', createdAt?: string) => ({
    number,
    repository: { nameWithOwner: repo },
    ...(createdAt ? { createdAt } : {}),
  });
  const fake = hostWith([
    [
      'is:pr',
      {
        data: {
          requested: { nodes: [node(1, 'o/r', 't')] },
          mine: { nodes: [node(1), node(2, 'o/s'), {}] },
        },
      },
    ],
  ]);
  await withGh(fake.gh, async () => {
    assert.deepEqual(await fake.host.requestedPulls(), [
      { repo: 'o/r', number: 1, created_at: 't' },
      { repo: 'o/s', number: 2 },
    ]);
  });
  const failing = hostWith([['is:pr', { errors: [{ message: 'nope' }] }]]);
  await withGh(failing.gh, async () => assert.rejects(failing.host.requestedPulls(), /nope/));
});

test('pullsOfBranch and landingPulls keep this repo’s own PRs, the merged ones newest first', async () => {
  const own = { nameWithOwner: 'O/R' };
  const fork = { nameWithOwner: 'x/r' };
  const fake = hostWith([
    [
      'open:pullRequests',
      {
        data: {
          repository: {
            open: {
              nodes: [
                { number: 5, mergedAt: null, headRefOid: 'h', headRepository: fork },
                { number: 6, mergedAt: null, headRefOid: 'h', headRepository: own },
              ],
            },
            merged: {
              nodes: [
                { number: 1, mergedAt: '2024-01-01', headRefOid: 'a', headRepository: own },
                {
                  number: 2,
                  mergedAt: '2024-02-01',
                  headRefOid: 'b',
                  headRepository: own,
                  commits: { nodes: [{ commit: { oid: 'c' } }] },
                },
                { number: 3, mergedAt: '2025-01-01', headRefOid: 'd', headRepository: fork },
              ],
            },
          },
        },
      },
    ],
    [
      'defaultBranchRef',
      {
        data: {
          repository: {
            nameWithOwner: 'O/R',
            defaultBranchRef: { name: 'main' },
            pullRequests: {
              nodes: [
                {
                  number: 8,
                  mergedAt: 'm',
                  closedAt: 'm',
                  baseRefName: 'main',
                  mergeCommit: { oid: 'sha' },
                  headRepository: own,
                },
                {
                  number: 9,
                  mergedAt: null,
                  closedAt: null,
                  baseRefName: 'dev',
                  mergeCommit: null,
                  headRepository: fork,
                },
              ],
            },
          },
        },
      },
    ],
  ]);
  await withGh(fake.gh, async () => {
    assert.deepEqual(await fake.host.pullsOfBranch('o/r', 'feature'), {
      open: [{ number: 6, headSha: 'h' }],
      merged: [
        { number: 2, mergedAt: '2024-02-01', headSha: 'b', commitShas: ['c'] },
        { number: 1, mergedAt: '2024-01-01', headSha: 'a', commitShas: [] },
      ],
    });
    assert.deepEqual(await fake.host.landingPulls('o/r', 'feature'), {
      defaultBranch: 'main',
      pulls: [{ number: 8, mergedAt: 'm', closedAt: 'm', base: 'main', mergeSha: 'sha' }],
    });
    assert.match(fake.calls()[0], / -f owner=o -f name=r -f branch=feature$/);
  });
});

test('addPendingReviewComment reuses the viewer’s pending review or starts one, and answers null when there is no PR', async () => {
  const found = (reviews: unknown[]) => ({
    data: {
      viewer: { login: 'me' },
      repository: { pullRequest: { id: 'PR1', reviews: { nodes: reviews } } },
    },
  });
  const comment = { path: 'a.ts', line: 3, side: 'L', body: 'hm' } as const;
  const thread = {
    data: { addPullRequestReviewThread: { thread: { comments: { nodes: [{ url: 'u' }] } } } },
  };
  const reuse = hostWith([
    [
      'viewer { login }',
      found([
        { id: 'R0', author: { login: 'other' } },
        { id: 'R1', author: { login: 'me' } },
      ]),
    ],
    ['addPullRequestReviewThread(', thread],
  ]);
  await withGh(reuse.gh, async () => {
    assert.deepEqual(await reuse.host.addPendingReviewComment('o/r', 7, comment), {
      review: 'R1',
      started: false,
      url: 'u',
    });
    assert.match(
      reuse.calls().at(-1) as string,
      /-f review=R1 -f path=a.ts -F line=3 -f side=LEFT -f body=hm$/,
    );
  });
  const start = hostWith([
    ['viewer { login }', found([])],
    [
      'addPullRequestReview(',
      { data: { addPullRequestReview: { pullRequestReview: { id: 'R2' } } } },
    ],
    ['addPullRequestReviewThread(', { data: { addPullRequestReviewThread: { thread: null } } }],
  ]);
  await withGh(start.gh, async () => {
    assert.deepEqual(
      await start.host.addPendingReviewComment('o/r', 7, { ...comment, side: 'R' }),
      { review: 'R2', started: true, url: null },
    );
    assert.match(start.calls().at(-1) as string, /-f side=RIGHT /);
  });
  const none = hostWith([
    ['viewer { login }', { data: { viewer: { login: 'me' }, repository: { pullRequest: null } } }],
  ]);
  await withGh(none.gh, async () =>
    assert.equal(await none.host.addPendingReviewComment('o/r', 7, comment), null),
  );
  const refused = hostWith([['viewer { login }', { errors: [{ message: 'denied' }] }]]);
  await withGh(refused.gh, async () =>
    assert.rejects(refused.host.addPendingReviewComment('o/r', 7, comment), /denied/),
  );
});

test('openPulls drops a fork’s PR and keeps the creation time when there is one', async () => {
  const fake = hostWith([
    [
      'pr list',
      [
        { number: 1, url: 'u1', createdAt: 't', isCrossRepository: false },
        { number: 2, url: 'u2', isCrossRepository: false },
        { number: 3, url: 'u3', isCrossRepository: true },
      ],
    ],
  ]);
  await withGh(fake.gh, async () => {
    assert.deepEqual(await fake.host.openPulls('o/r', 'b'), [
      { number: 1, url: 'u1', createdAt: 't' },
      { number: 2, url: 'u2' },
    ]);
    assert.equal(
      fake.calls()[0],
      'pr list --repo o/r --head b --state open --json number,url,createdAt,isCrossRepository --limit 30',
    );
  });
});

test('isGone says a missing PR or repo, not a failure that may pass', () => {
  assert.equal(isGone(new Error('no such PR')), true);
  assert.equal(isGone(new Error('no such repo')), true);
  assert.equal(isGone(new Error('Could not resolve to a PullRequest with the number of 4.')), true);
  assert.equal(isGone(new Error('HTTP 502')), false);
});

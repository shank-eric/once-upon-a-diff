/*
 * GitHub, through the gh CLI: the one place the bridge runs it, builds its arguments and knows GitHub's API (paths,
 * GraphQL queries, field names, enums), with ONCE_UPON_GH standing in for gh in tests. The services call `githubHost`'s
 * domain calls (host-types.ts's `CodeHost`) through foundation/src/gh.ts (the only importer of this folder, enforced by
 * depcruise), which hands it the environment config.json asks for (GITHUB_TOKEN dropped, so gh answers as the logged-in
 * user). The calls answer in our own types: what to do with an answer stays with the caller. One file per kind of
 * call (compare, comments, pull, open-pulls, branch-pulls, pending-review) over run.ts, the gh runner. `runGh`,
 * `ghApiJson` and `ghGraphql` stay exported for this package's own tests.
 */
import type { CodeHost } from '../host-types.ts';
import { branchPullsCalls } from './branch-pulls.ts';
import { commentsCalls } from './comments.ts';
import { compareCalls } from './compare.ts';
import { openPullsCalls } from './open-pulls.ts';
import { pendingReviewCalls } from './pending-review.ts';
import { pullCalls } from './pull.ts';
import { ghThrough } from './run.ts';

export { parseStoredPr, readStoredPr, writeStoredPr } from './stored-pr.ts';
export { ghApiJson, ghGraphql, isGone, runGh, type GhOptions } from './run.ts';

/**
 * The domain calls over gh. `env` is read on every call (config.json can change what gh runs as while the bridge runs):
 * foundation/gh.ts passes the one that drops GITHUB_TOKEN when asked.
 */
export function githubHost(env: () => NodeJS.ProcessEnv): CodeHost {
  const runner = ghThrough(env);
  return {
    async viewer() {
      return (await runner.api<{ login?: string } | null>('user'))?.login || null;
    },
    ...pullCalls(runner),
    ...compareCalls(runner),
    ...commentsCalls(runner),
    ...openPullsCalls(runner),
    ...branchPullsCalls(runner),
    ...pendingReviewCalls(runner),
  };
}

/* ONCE_UPON_GH stands in for gh in tests. Only foundation/src/gh.ts imports this folder. */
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

import { githubHost } from '@once-upon-a-diff/adapters/github';
import { ghEnv } from './settings.ts';

export { isGone, readStoredPr, writeStoredPr } from '@once-upon-a-diff/adapters/github';

/** The host's domain calls, run with the environment config.json asks for. */
export const github = githubHost(() => ghEnv());

/** A PR's head branch, for a run started with `--pr N` and no branch (see adapters/github/). */
export const prHeadBranch = (repo: string, number: number): Promise<string | null> =>
  github.prHeadBranch(repo, number);

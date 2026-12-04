/**
 * The code host as the logged-in gh user: config.json decides whether GITHUB_TOKEN is dropped from the environment
 * (ghEnv). The calls themselves, and the host's paths, queries and field names, are in adapters/github/, which only
 * this file imports; everything else calls `github` and gets our own types (adapters/host-types.ts).
 */
import { githubHost } from '@once-upon-a-diff/adapters/github';
import { ghEnv } from './settings.ts';

export { isGone, readStoredPr, writeStoredPr } from '@once-upon-a-diff/adapters/github';

/** The host's domain calls, run with the environment config.json asks for. */
export const github = githubHost(() => ghEnv());

/** A PR's head branch, for a run started with `--pr N` and no branch (see adapters/github/). */
export const prHeadBranch = (repo: string, number: number): Promise<string | null> =>
  github.prHeadBranch(repo, number);

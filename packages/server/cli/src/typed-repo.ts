// A warning only, and it stays one (ADR-25): the repo is still written.
import { canonicalCasing, repoOfCheckout, typedRepoNote } from '@once-upon-a-diff/foundation/repos';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { err } from './output.ts';

/** Says on stderr why `typed` looks wrong, when it does. `cwd` is the checkout the command runs for. */
export function warnTypedRepo(home: string, typed: string | null, cwd: string): void {
  if (!typed) {
    return;
  }
  const note = typedRepoNote(home, typed, {
    cardRepos: new BacklogStore(home).listed().map((item) => item.repo),
    origin: repoOfCheckout(cwd),
  });
  if (note) {
    err(`once-upon: ${note}\n`);
  }
}

/** The repo in the spelling the origin or other cards use: `everfi/everfi-frontend` is stored as `EverFi/everfi-frontend`. */
export function cardRepoOf(home: string, typed: string | null, cwd: string): string | null {
  return canonicalCasing(typed, {
    origin: repoOfCheckout(cwd),
    cardRepos: new BacklogStore(home).listed().map((item) => item.repo),
  });
}

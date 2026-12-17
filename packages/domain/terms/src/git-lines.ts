/* no route, verb or agent runs the force-push line, and the app never force-pushes (ADR-09) */

/** What the force-with-lease line is built from: the branch, the remote tip the page saw, and the commit to put there. */
export interface ForceLeaseParts {
  branch: string;
  expectedSha: string;
  headSha: string;
}

const SHA = /^[0-9a-f]{7,64}$/;
/** Branch names git allows that are safe in a pasted shell line: no spaces, quotes, `$`, backticks or a leading dash. */
const SAFE_BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./+@-]*$/;

export function forceLeaseLine(parts: ForceLeaseParts): string | null {
  const { branch, expectedSha, headSha } = parts;
  if (
    !SAFE_BRANCH.test(branch) ||
    branch.includes('..') ||
    !SHA.test(expectedSha) ||
    !SHA.test(headSha)
  ) {
    return null;
  }
  return `git push --force-with-lease=${branch}:${expectedSha} origin ${headSha}:refs/heads/${branch}`;
}

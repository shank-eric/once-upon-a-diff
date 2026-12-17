/** every outside ref reaches git after `--end-of-options`, which `git rev-parse` learned in 2.30; doctor reports it */
export const MIN_GIT = { major: 2, minor: 30 };

export function gitVersionProblem(text: string | null | undefined): string | null {
  const found = /(\d+)\.(\d+)/.exec(String(text ?? ''));
  if (!found) {
    return null;
  }
  const [major, minor] = [Number(found[1]), Number(found[2])];
  if (major > MIN_GIT.major || (major === MIN_GIT.major && minor >= MIN_GIT.minor)) {
    return null;
  }
  return `needs git ${MIN_GIT.major}.${MIN_GIT.minor} or newer (found ${major}.${minor}): rev-parse takes --end-of-options from 2.30`;
}

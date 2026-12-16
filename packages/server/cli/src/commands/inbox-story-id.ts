import { Listening, repoAt } from '@once-upon-a-diff/core/features/listeners/service';
import { cwdOf } from '../run-context.ts';

/**
 * --story's story id. It takes the id itself, a PR (owner/name#N or its URL), or a bare PR number in the repo of
 * this checkout. A PR's story is the one the bridge has for it, else the id `once-upon publish` will give it.
 */
export function storyIdOf(
  home: string,
  value: string,
  repoHere: () => string | null = () => repoAt(cwdOf()),
): string {
  return new Listening(home).resolveStory(value, repoHere);
}

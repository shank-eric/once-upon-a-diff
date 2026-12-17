import { Listening, repoAt } from '@once-upon-a-diff/core/features/listeners/service';
import { cwdOf } from '../run-context.ts';

/** A PR's story is the one the bridge has for it, else the id `once-upon publish` will give it. */
export function storyIdOf(
  home: string,
  value: string,
  repoHere: () => string | null = () => repoAt(cwdOf()),
): string {
  return new Listening(home).resolveStory(value, repoHere);
}

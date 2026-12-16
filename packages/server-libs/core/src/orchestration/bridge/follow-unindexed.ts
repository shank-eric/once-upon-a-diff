/** A follow never publishes over or beside a story that is on disk but not in stories.json. */
import path from 'node:path';
import { checkoutFor } from '@once-upon-a-diff/foundation/repos';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import { STORY_FOLDER, keptDirOf, mainCheckout } from '@once-upon-a-diff/stories/placement';
import { storyIdForPr } from '@once-upon-a-diff/terms/ids';
import type { Told } from './follow-told.ts';

/** A story folder for the PR's story id that stories.json does not name: in a checkout's .once-upon or in the home. */
function unindexedPrStory(home: string, told: Told, number: number): string | null {
  const id = storyIdForPr(told.repo, number);
  const known = checkoutFor(home, told.repo);
  const tops = [told.checkout, ...(known ? [known] : [])];
  const dirs = tops.map((top) => path.join(mainCheckout(top), STORY_FOLDER, id));
  return [...dirs, path.join(home, id), keptDirOf(home, id)].find(isStoryDir) ?? null;
}

/** True, with one log line, when a story for the PR's id is on disk but not in stories.json: the follow leaves it alone. */
export function heldUnindexed(
  deps: { home: string; log?: (line: string) => void },
  told: Told,
  number: number,
): boolean {
  const unindexed = unindexedPrStory(deps.home, told, number);
  if (unindexed) {
    deps.log?.(
      `story ${told.id} did not follow ${told.repo}#${number}: ${unindexed} holds a story that stories.json does not name; run \`once-upon doctor --fix\` (or \`once-upon stories index ID DIR\` for one in a checkout)`,
    );
  }
  return !!unindexed;
}

import { brokenIndexFiles } from '@once-upon-a-diff/stories/placement';
import { storiesToIndex } from '../story-index-repair.ts';
import { type Check, type Finding, firstFive } from './finding.ts';

export const storiesIndexCheck: Check = ({ home, fix }) => {
  const { missing, dead, unreadable, readError, notFound } = storiesToIndex(home, { write: fix });
  const ids = [...missing, ...dead];
  const found: Finding[] = [];
  if (readError) {
    found.push({
      level: 'WARN',
      name: 'stories.json cannot be read',
      detail: `${readError}: stories.json is left as it is, and nothing was checked or indexed`,
      fix: 'Fix the file permissions or the disk, then run: once-upon doctor',
    });
  }
  if (unreadable) {
    found.push({
      level: fix ? 'PASS' : 'WARN',
      name: 'stories.json unreadable',
      detail: fix
        ? 'stories.json was not a plain object: it was set aside as stories.json.broken-*, and the index was rebuilt from the story folders'
        : 'stories.json is not a plain object (bad JSON, [] or a scalar): `--fix` sets it aside as stories.json.broken-* and rebuilds it from the story folders',
      fix: fix ? null : 'Run: once-upon doctor --fix',
    });
  }
  if (notFound) {
    found.push({
      level: 'WARN',
      name: 'Recorded stories with no index entry and no home folder',
      detail: `${notFound} stories recorded in story-kinds.json are neither in stories.json nor in a folder of ${home}: they may live in a checkout (not served until each is indexed with \`once-upon stories index ID DIR\`, ID the story id and DIR its .once-upon/ID folder) or be gone`,
    });
  }
  const aside = brokenIndexFiles(home);
  if (aside.length) {
    found.push({
      level: 'WARN',
      name: 'A broken stories.json was set aside',
      detail: `${firstFive(aside)} in ${home}: the stories it listed that live in a checkout are not served until each is indexed again with \`once-upon stories index ID DIR\` (ID is the story id, DIR its .once-upon/ID folder)`,
      fix: 'Delete the stories.json.broken-* file once its stories are back: this warning goes with it',
    });
  }
  if (ids.length) {
    found.push(
      fix
        ? {
            level: 'PASS',
            name: 'Stories not in the index',
            detail: `${ids.length} story folders added to stories.json (${missing.length} missing, ${dead.length} pointing at a folder that is gone)`,
          }
        : {
            level: 'WARN',
            name: 'Stories not in the index',
            detail: `${ids.length} story folders have no live entry in stories.json (${missing.length} missing, ${dead.length} dead): ${firstFive(ids)}`,
            fix: 'Run: once-upon doctor --fix',
          },
    );
  }
  return found;
};

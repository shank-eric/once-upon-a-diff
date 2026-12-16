import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readIndex } from '@once-upon-a-diff/stories/placement';
import { readMeta, stateKeyOf } from '@once-upon-a-diff/stories/meta';
import { stateKeyForPr } from '@once-upon-a-diff/terms/ids';
import { keepLandedStories, landedRootStories } from '../keep-stories.ts';
import { homeStoryFolders } from '../story-index-repair.ts';
import { storiesToHome } from '../story-home.ts';
import { storiesToCard, storyCardDisagreements } from '../story-card-migration.ts';
import { STEP_WORDS, type LinkStep } from '../story-card-rule.ts';
import { inboxStoryProblems, stateFolderProblems } from '../doctor-joins.ts';
import { type Check, type Finding, type DoctorStoryFacts, firstFive, lookAt } from './finding.ts';

/**
 * The folders under a folder with how many files each holds, and the ones that cannot be read: one folder that cannot be
 * read is listed apart and does not stop the rest being looked at. A folder that is not there has none.
 */
function folderNames(dir: string): {
  folders: { name: string; files: number }[];
  unreadable: string[];
} {
  const folders: { name: string; files: number }[] = [];
  const unreadable: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      unreadable.push(path.basename(dir));
    }
    return { folders, unreadable };
  }
  for (const entry of entries.filter((one) => one.isDirectory())) {
    try {
      folders.push({ name: entry.name, files: readdirSync(path.join(dir, entry.name)).length });
    } catch {
      unreadable.push(entry.name);
    }
  }
  return { folders, unreadable };
}

/**
 * The `story` of each inbox line, read straight from the file: the Inbox class chmods the home when made, and its reader
 * skips the types it no longer knows (`position`), which still name stories.
 */
function inboxStories(home: string): string[] {
  try {
    return readFileSync(path.join(home, 'inbox.jsonl'), 'utf8')
      .split('\n')
      .flatMap((text) => {
        try {
          const story: unknown = text.trim() ? JSON.parse(text)?.story : null;
          return typeof story === 'string' ? [story] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

export function readStoryFacts(home: string): DoctorStoryFacts {
  const stories = new StoryStore({ home })
    .dirs()
    .map(({ id, dir }) => ({ id, meta: readMeta(dir) }));
  const indexed = Object.keys(readIndex(home));
  const onDisk = homeStoryFolders(home).map(({ id, dir }) => ({ id, meta: readMeta(dir) }));
  const builds = Object.values(new Builds(home).all());
  const prKeys = builds.flatMap((build) =>
    build.repo && build.number ? [stateKeyForPr(build.repo, build.number)] : [],
  );
  return {
    stories,
    indexed,
    storyIds: new Set([
      ...indexed,
      ...stories.map((story) => story.id),
      ...onDisk.map((story) => story.id),
    ]),
    builds,
    stateKeys: new Set([
      ...[...stories, ...onDisk].map((story) => stateKeyOf(story.id, story.meta)),
      ...prKeys,
    ]),
  };
}

const NO_STORY = ', in no story of stories.json and with no story folder';

/** State folders and inbox entries each belong to a story: one in stories.json or with a story folder on disk. */
export const storyCheck: Check = ({ home, stories: facts }) => {
  const { stories, indexed, storyIds, stateKeys } = facts();
  const { folders, unreadable } = folderNames(path.join(home, 'state'));
  const inbox = inboxStories(home);
  const found: Finding[] = [
    lookAt(
      'State folders',
      stateFolderProblems(folders, storyIds, stateKeys),
      'every folder in state/ is a story or a PR story',
      { where: NO_STORY },
    ),
  ];
  if (unreadable.length) {
    found.push({
      level: 'WARN',
      name: 'Unreadable state folders',
      detail: `${unreadable.length} that doctor could not read, so it did not check: ${firstFive(unreadable)}`,
    });
  }
  found.push(
    lookAt(
      'Inbox stories',
      inboxStoryProblems(inbox, storyIds),
      'every story in inbox.jsonl is a story',
      { where: NO_STORY },
    ),
  );
  const goneIds = new Set(indexed.filter((id) => !stories.some((story) => story.id === id)));
  const goneFolders = folders.filter((folder) => goneIds.has(folder.name)).length;
  const goneEvents = inbox.filter((story) => goneIds.has(story)).length;
  if (goneFolders || goneEvents) {
    found.push({
      level: 'INFO',
      name: 'Index-only stories',
      detail: `${goneIds.size} ids in stories.json have no story folder now: ${goneFolders} state folders and ${goneEvents} inbox events belong to them`,
    });
  }
  return found;
};

/** Story folders of landed work at the home's root go under kept-stories/ with `--fix`; a plain doctor counts them. */
export const keptStoriesCheck: Check = ({ home, fix }) => {
  if (fix) {
    const moved = keepLandedStories(home);
    return moved.length
      ? [
          {
            level: 'PASS',
            name: 'Kept stories',
            detail: `${moved.length} landed story folders moved under kept-stories/`,
          },
        ]
      : [];
  }
  const { landed } = landedRootStories(home);
  return landed.length
    ? [
        {
          level: landed.length > 20 ? 'WARN' : 'INFO',
          name: 'Kept stories',
          detail: `${landed.length} landed story folders sit at the home's root`,
          fix: 'Run: once-upon doctor --fix (moves them under kept-stories/)',
        },
      ]
    : [];
};

/**
 * Local stories told in a worktree (or kept after one) go into the home with their repo and main checkout recorded (story-home.ts).
 * A plain doctor is the dry run and lists the ones that would move and the ones that cannot; `--fix` writes.
 */
export const storiesHomeCheck: Check = ({ home, fix }) => {
  const { done, listed } = storiesToHome(home, { write: fix });
  const found: Finding[] = [];
  if (done.length) {
    found.push(
      fix
        ? {
            level: 'PASS',
            name: 'Stories in the home',
            detail: `${done.length} local stories moved or filled`,
          }
        : {
            level: 'INFO',
            name: 'Stories in the home',
            detail: `${done.length} local stories would move into the home with their repo and checkout recorded`,
            fix: 'Run: once-upon doctor --fix',
          },
    );
  }
  if (listed.length) {
    found.push({
      level: 'WARN',
      name: 'Stories not in the home',
      detail: `${listed.length} local stories lack a recorded field, nothing was attached by guess: ${listed
        .slice(0, 20)
        .map((one) => `${one.id} (${one.why})`)
        .join('; ')}`,
    });
  }
  return found;
};

const stepCounts = (done: { step: LinkStep }[]): string =>
  (Object.keys(STEP_WORDS) as LinkStep[])
    .map((step) => [step, done.filter((one) => one.step === step).length] as const)
    .filter(([, count]) => count)
    .map(([step, count]) => `${count} ${step}`)
    .join(', ');

/**
 * A local story records its card (story-card-migration.ts, the rule in story-card-rule.ts). A plain doctor counts what would be
 * written, by step, and what is left alone, and names `doctor --story-cards`, which prints each one; `--fix` writes (and journals it: `doctor --undo-story-cards` takes it back).
 */
export const storiesCardCheck: Check = ({ home, fix, stories: facts }) => {
  const { done, listed } = storiesToCard(home, { write: fix });
  const found: Finding[] = [];
  if (done.length) {
    const steps = stepCounts(done);
    found.push(
      fix
        ? {
            level: 'PASS',
            name: 'Stories name their card',
            detail: `${done.length} local stories now record their card (${steps}); undo: once-upon doctor --undo-story-cards`,
          }
        : {
            level: 'INFO',
            name: 'Stories name their card',
            detail: `${done.length} local stories would record their card (${steps}); every link, each with its step: once-upon doctor --story-cards`,
            fix: 'Run: once-upon doctor --fix',
          },
    );
  }
  if (listed.length) {
    found.push({
      level: 'INFO',
      name: 'Stories with no card recorded',
      detail: `${listed.length} local stories left alone, each with why: once-upon doctor --story-cards`,
    });
  }
  const disagree = storyCardDisagreements(
    home,
    facts().stories.map(({ id, meta }) => ({ id, ...meta })),
  );
  if (disagree.length) {
    found.push({
      level: 'WARN',
      name: 'Story and card disagree',
      detail: firstFive(disagree),
    });
  }
  return found;
};

/* It takes the browser lane of the heavy lock itself: never wrap it in `once-upon heavy`. */
import path from 'node:path';
import {
  launchShooter,
  type LaunchShooter,
  type Shooter,
} from '@once-upon-a-diff/adapters/browser';
import { revParse } from '@once-upon-a-diff/adapters/git';
import { withHeavyLock } from '@once-upon-a-diff/adapters/heavy-lock';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { writeText } from '@once-upon-a-diff/adapters/stores/fs/files';
import { repoOfCheckout } from '@once-upon-a-diff/foundation/repos';
import {
  readSettings,
  repoSettings,
  type ScreensSettings,
} from '@once-upon-a-diff/foundation/settings';
import type { PlanChapter } from './chapters.ts';
import { planShoots, type Screen, type Todo } from './story-shoot-plan.ts';
import { requestOf, shootAll } from './story-shoot-screens.ts';
import type { StoryOpts, StoryRun } from './story-tool.ts';

export { shotProblem } from './story-shoot-screens.ts';

/** What the verb reaches outside for; a test swaps them for fakes (no browser, no real lock). */
export interface ShootDeps {
  launch: LaunchShooter;
  withLock: typeof withHeavyLock;
}

let deps: ShootDeps = { launch: launchShooter, withLock: withHeavyLock };

/** Replaces the verb's outside calls; returns what to pass back to put them back. */
export function setShootDeps(next: ShootDeps): ShootDeps {
  const before = deps;
  deps = next;
  return before;
}

/** `url` read against the recipe's `ready` URL when it has no host; as it is when that cannot be done. */
function absolute(url: string, ready: string | undefined): string {
  try {
    return new URL(url, ready).href;
  } catch {
    return url;
  }
}

async function startShooter(
  recipe: ScreensSettings,
  repo: string,
  { wanted, logFile, gaps }: { wanted: Todo[]; logFile: string; gaps: string[] },
): Promise<Shooter | null> {
  let shooter: Shooter | undefined;
  try {
    shooter = await deps.launch(recipe, repo, { logFile });
    const requests = wanted.flatMap((one) =>
      one.screens.map((screen) => {
        const request = requestOf(one.key, screen);
        return { ...request, url: absolute(request.url, recipe.ready) };
      }),
    );
    await shooter.prepare?.(requests);
    return shooter;
  } catch (err) {
    await shooter?.close().catch(() => undefined);
    wanted.forEach((one) =>
      one.screens.forEach((screen) =>
        gaps.push(
          `${one.key}/${screen.id}: could not start the app or browser (${(err as Error).message})`,
        ),
      ),
    );
    return null;
  }
}

/** A cypress run reaches its own app and needs none unless it has `start`; then only `ready` says when it is up. */
const lacksReady = (recipe: ScreensSettings): boolean =>
  !recipe.ready && (recipe.engine !== 'cypress' || Boolean(recipe.start));

function headOf(opts: StoryOpts, repo: string): string {
  try {
    return opts.head ? revParse(repo, opts.head) : revParse(repo, 'HEAD');
  } catch {
    return '';
  }
}

function writeGaps(dir: string, gaps: string[], run: StoryRun): void {
  const file = path.join(dir, 'screens-gaps.md');
  writeText(file, gaps.length ? gaps.map((gap) => `- ${gap}`).join('\n') + '\n' : '');
  run.say(
    gaps.length
      ? `story shoot: ${gaps.length} screen(s) not shot, see ${file}`
      : 'story shoot: done',
  );
}

const readScreens = (opts: StoryOpts) =>
  readJson<Record<string, Screen[]>>(opts.screens ?? path.join(opts.dir, 'screens.json'), {}) ?? {};

interface InLock {
  recipe: ScreensSettings;
  repo: string;
  opts: StoryOpts;
  wanted: Todo[];
  chapters: PlanChapter[];
  ctx: { storyDir: string; head: string; source: ScreensSettings['source'] };
  gaps: string[];
}

async function shootInLock({ recipe, repo, opts, wanted, chapters, ctx, gaps }: InLock) {
  const shooter = await startShooter(recipe, repo, {
    wanted,
    logFile: path.join(opts.dir, 'screens-engine.log'),
    gaps,
  });
  if (!shooter) {
    return;
  }
  try {
    await shootAll(shooter, { todo: wanted, chapters }, ctx, gaps);
  } finally {
    await shooter.close();
  }
}

export async function shootStory(home: string, opts: StoryOpts, run: StoryRun): Promise<void> {
  const repo = opts.repo ? path.resolve(opts.repo) : '';
  if (!repo || !opts.storyDir) {
    throw new Error('story shoot needs --repo <checkout> and --story-dir <the story folder>');
  }
  const file = path.join(opts.dir, 'chapters.json');
  const plan = readJson<{ chapters?: PlanChapter[] }>(file);
  if (!plan) {
    throw new Error(`no chapters.json to read at ${file}`);
  }
  const chapters = plan.chapters ?? [];
  const screens = readScreens(opts);
  const recipe = repoSettings(readSettings(home), repoOfCheckout(repo)).screens;
  if (!recipe) {
    run.say('story shoot: no screens recipe for this repo, nothing shot');
    writeGaps(opts.dir, ['no screens recipe for this repo'], run);
    return;
  }
  if (lacksReady(recipe)) {
    const why =
      'the screens recipe has no `ready` URL (set repos.<repo>.screens.ready, a URL that answers once the app is up)';
    run.say(`story shoot: ${why}, nothing shot`);
    writeGaps(opts.dir, [why], run);
    return;
  }
  const head = headOf(opts, repo);
  const planned = planShoots(chapters, screens, head, repo);
  planned.said.forEach((line) => run.say(line));
  const gaps = planned.gaps;
  const wanted = planned.todo.filter((one) => one.screens.length);
  if (wanted.length) {
    const ctx = { storyDir: opts.storyDir, head, source: recipe.source };
    await deps.withLock(
      opts.agent ?? 'story-shoot',
      'browser',
      () => shootInLock({ recipe, repo, opts, wanted, chapters, ctx, gaps }),
      { say: (line) => run.say(line) },
    );
    writeJsonAtomic(file, plan);
  }
  writeGaps(opts.dir, gaps, run);
}

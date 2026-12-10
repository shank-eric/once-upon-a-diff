/*
 * `once-upon story shoot`: shoots the screens a chapter shows into the story's shots/ folder, so the storyteller needs no second
 * agent for it. D/screens.json says what to shoot, `{ "<chapter key>": [{ id, caption, url, refs?, full? }] }`; the repo's
 * `screens` setting says how to serve the app (foundation/settings.ts). Limits are story-shots.ts's: three shots a chapter, twelve
 * a story (a fourth or thirteenth is a gap, not an error), 1.5 MB each, 1280 wide, the viewport's crop unless a screen asks for
 * `full`. A page that answers an error status or shows an error alert is not shot. A chapter that already has shots is shot again only when one of its
 * files changed since the shots' `at` commit (git trouble of any kind counts as changed); when nothing needs shooting, no app,
 * browser or lock is started. What could not be shot goes in D/screens-gaps.md and the verb still succeeds. The browser run takes
 * the browser lane of the heavy lock itself, so a caller must not wrap the verb in `once-upon heavy`. The recipe's `engine` picks
 * who takes the shots (adapters/browser.ts): Playwright shoots each screen as it is asked; a batch engine (`cypress`, the repo's own
 * browser-test command) is `prepare`d once with every screen that may be shot, and its output goes to D/screens-engine.log.
 */
import path from 'node:path';
import {
  launchShooter,
  type LaunchShooter,
  type Shooter,
  type ShotRequest,
} from '@once-upon-a-diff/adapters/browser';
import { filesChanged, revParse } from '@once-upon-a-diff/adapters/git';
import { withHeavyLock } from '@once-upon-a-diff/adapters/heavy-lock';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { removeFile, writeText } from '@once-upon-a-diff/adapters/stores/fs/files';
import { repoOfCheckout } from '@once-upon-a-diff/foundation/repos';
import {
  readSettings,
  repoSettings,
  type ScreensSettings,
} from '@once-upon-a-diff/foundation/settings';
import type { ChapterShot } from '@once-upon-a-diff/contracts/types';
import type { PlanChapter } from './chapters.ts';
import { addShot, shotOf, shotsDir, SHOT_LIMITS } from './story-shots.ts';
import type { StoryOpts, StoryRun } from './story-tool.ts';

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

/** One screen asked for in screens.json. */
interface Screen {
  id: string;
  caption?: string;
  url: string;
  refs?: string[];
  full?: boolean;
}

/**
 * Why a shot's page is refused: the response was an error status, or its alert text (role=alert and [data-error] elements, not the
 * whole page, so prose that mentions errors is fine) says it failed or found nothing. Null when the page is fine.
 */
export function shotProblem(result: { status: number; alerts: string }): string | null {
  if (result.status >= 400) {
    return `the page answered ${result.status}`;
  }
  const found = /\b(error|could not be loaded|no results)\b/i.exec(result.alerts);
  return found ? `the page says "${found[0]}"` : null;
}

interface Todo {
  chapter: PlanChapter;
  key: string;
  screens: Screen[];
}

const isStale = (chapter: PlanChapter, head: string, repo: string): boolean => {
  const shots = (chapter.shots ?? []).map(shotOf);
  if (!shots.length || shots.some((shot) => !shot?.at)) {
    return true;
  }
  const files = (chapter.files ?? []).map((file) => (typeof file === 'string' ? file : file.rel));
  return shots.some(
    (shot) => shot && shot.at !== head && filesChanged(repo, shot.at as string, head, files),
  );
};

interface Plan {
  todo: Todo[];
  gaps: string[];
  said: string[];
}

/** The first `room` screens of `asked`; the rest go in `gaps` saying `why`. */
function fitting(
  key: string,
  asked: Screen[],
  room: number,
  why: string,
  gaps: string[],
): Screen[] {
  asked.slice(Math.max(room, 0)).forEach((screen) => gaps.push(`${key}/${screen.id}: ${why}`));
  return asked.slice(0, Math.max(room, 0));
}

/** Which chapters to shoot and which screens fit the limits; what is left out is a gap line. */
function planShoots(
  chapters: PlanChapter[],
  screens: Record<string, Screen[]>,
  head: string,
  repo: string,
): Plan {
  const plan: Plan = { todo: [], gaps: [], said: [] };
  for (const chapter of chapters) {
    const key = String(chapter.key ?? '');
    const asked = Array.isArray(screens[key]) ? screens[key] : [];
    if (!asked.length) {
      continue;
    }
    if (!isStale(chapter, head, repo)) {
      plan.said.push(`chapter ${key}: unchanged UI, not re-shot`);
      continue;
    }
    const why = `a chapter holds at most ${SHOT_LIMITS.perChapter} shots`;
    const kept = fitting(key, asked, SHOT_LIMITS.perChapter, why, plan.gaps);
    plan.todo.push({ chapter, key, screens: kept });
  }
  return plan;
}

/** A chapter key made a shot-name part: lower-case letters, digits and hyphens ("The loader" is "the-loader"). */
const shotSlug = (key: string): string =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** What an engine is asked for one screen. */
const requestOf = (key: string, screen: Screen): ShotRequest => ({
  key: `${key}/${screen.id}`,
  name: `${shotSlug(key)}-${screen.id}`,
  url: screen.url,
  viewport: SHOT_LIMITS.viewport,
  fullPage: screen.full === true,
  maxHeight: SHOT_LIMITS.maxHeight,
});

/** `url` read against the recipe's `ready` URL when it has no host; as it is when that cannot be done. */
function absolute(url: string, ready: string | undefined): string {
  try {
    return new URL(url, ready).href;
  } catch {
    return url;
  }
}

/** Shoots one screen into the story folder; the chapter's shot, or null with the reason in `gaps`. */
async function shootOne(
  shooter: Shooter,
  { key, screen }: { key: string; screen: Screen },
  ctx: { storyDir: string; head: string; source: ScreensSettings['source'] },
  gaps: string[],
): Promise<ChapterShot | null> {
  const says = `${key}/${screen.id}`;
  try {
    const result = await shooter.shoot(requestOf(key, screen));
    const problem = shotProblem(result);
    if (problem) {
      gaps.push(`${says}: ${problem}`);
      return null;
    }
    const saved = addShot(ctx.storyDir, result.file, `${requestOf(key, screen).name}.png`);
    return shotOf({
      id: screen.id,
      file: saved.file,
      caption: screen.caption,
      source: ctx.source,
      url: screen.url,
      refs: screen.refs,
      width: saved.width,
      height: saved.height,
      at: ctx.head,
    });
  } catch (err) {
    gaps.push(`${says}: ${(err as Error).message}`);
    return null;
  }
}

/** Shoots every planned screen, one chapter after another; writes each chapter's new `shots` (old files of a re-shot chapter that are not new ones go). */
async function shootAll(
  shooter: Shooter,
  { todo, chapters }: { todo: Todo[]; chapters: PlanChapter[] },
  ctx: { storyDir: string; head: string; source: ScreensSettings['source'] },
  gaps: string[],
): Promise<void> {
  for (const { chapter, key, screens: asked } of todo) {
    // the story's room is counted now, from what every other chapter holds after the chapters shot before this one
    const others = chapters.reduce(
      (sum, other) => sum + (other === chapter ? 0 : (other.shots?.length ?? 0)),
      0,
    );
    const why = `a story holds at most ${SHOT_LIMITS.perStory} shots`;
    const screens = fitting(key, asked, SHOT_LIMITS.perStory - others, why, gaps);
    const shots: ChapterShot[] = [];
    for (const screen of screens) {
      const shot = await shootOne(shooter, { key, screen }, ctx, gaps);
      if (shot) {
        shots.push(shot);
      }
    }
    if (!shots.length) {
      continue; // the old shots stay: a failed re-shoot never leaves the chapter bare
    }
    const kept = new Set(shots.map((shot) => shot.file));
    for (const old of chapter.shots ?? []) {
      if (old.file && !kept.has(old.file)) {
        removeFile(path.join(shotsDir(ctx.storyDir), old.file));
      }
    }
    chapter.shots = shots;
  }
}

/**
 * Launches the recipe's engine and, for a batch engine, runs it once over every screen that may be shot (the per-story limit is
 * counted later, so a screen it drops is shot and unused). A launch or run that fails is a gap for every planned screen; null then.
 */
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

/**
 * Playwright reads screen URLs against `ready` and polls it. A cypress run reaches its own app and needs none, unless it has
 * `start`: the app is served first, and only `ready` says when it is up.
 */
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
  const screens =
    readJson<Record<string, Screen[]>>(opts.screens ?? path.join(opts.dir, 'screens.json'), {}) ??
    {};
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
  const planned = planShoots(plan.chapters ?? [], screens, head, repo);
  planned.said.forEach((line) => run.say(line));
  const gaps = planned.gaps;
  const wanted = planned.todo.filter((one) => one.screens.length);
  if (wanted.length) {
    const ctx = { storyDir: opts.storyDir, head, source: recipe.source };
    await deps.withLock(
      opts.agent ?? 'story-shoot',
      'browser',
      async () => {
        const shooter = await startShooter(recipe, repo, {
          wanted,
          logFile: path.join(opts.dir, 'screens-engine.log'),
          gaps,
        });
        if (!shooter) {
          return;
        }
        try {
          await shootAll(shooter, { todo: wanted, chapters: plan.chapters ?? [] }, ctx, gaps);
        } finally {
          await shooter.close();
        }
      },
      { say: (line) => run.say(line) },
    );
    writeJsonAtomic(file, plan);
  }
  writeGaps(opts.dir, gaps, run);
}

import path from 'node:path';
import type { Shooter, ShotRequest } from '@once-upon-a-diff/adapters/browser';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import type { ScreensSettings } from '@once-upon-a-diff/foundation/settings';
import type { ChapterShot } from '@once-upon-a-diff/contracts/types';
import type { PlanChapter } from './chapters.ts';
import { fitting, type Screen, type Todo } from './story-shoot-plan.ts';
import { addShot, shotOf, shotsDir, SHOT_LIMITS } from './story-shots.ts';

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

/** A chapter key made a shot-name part: lower-case letters, digits and hyphens ("The loader" is "the-loader"). */
const shotSlug = (key: string): string =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** What an engine is asked for one screen. */
export const requestOf = (key: string, screen: Screen): ShotRequest => ({
  key: `${key}/${screen.id}`,
  name: `${shotSlug(key)}-${screen.id}`,
  url: screen.url,
  viewport: SHOT_LIMITS.viewport,
  fullPage: screen.full === true,
  maxHeight: SHOT_LIMITS.maxHeight,
});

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
export async function shootAll(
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
    const screens = fitting({ key, asked, room: SHOT_LIMITS.perStory - others, why, gaps });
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

/*
 * A local story's screenshots: PNGs kept in its folder, shots/<name>.png, that a chapter lists in `shots` and the local page
 * shows beside the chapter's text. This is the one place for their limits, the check that a file is a PNG (its 8-byte
 * signature and the size in its IHDR chunk, no decoder), what a chapter's `shots` may not be, and reading one for the
 * route that serves it and copying one in. Writes go through the adapters.
 */
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { REF_ID } from '@once-upon-a-diff/terms/line-refs';
import { copyFileAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir, fileNamesIn, removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import type { ChapterShot, ShotData } from '@once-upon-a-diff/contracts/types';

/** The shoot step that comes later takes its viewport from here too. */
export const SHOT_LIMITS = {
  perChapter: 3,
  perStory: 12,
  /** bytes, one file */
  bytes: 1.5 * 1024 * 1024,
  /** the viewport a shot is cropped to, and so the widest a shot is */
  viewport: { width: 1280, height: 800 },
  /** the tallest, for a shot that asks for the full page */
  maxHeight: 4000,
  caption: 200,
} as const;

/** A shot's file name in shots/: lower-case letters, digits and hyphens, .png. */
export const SHOT_NAME = /^[a-z0-9-]{1,76}\.png$/;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_END = 24; // signature, the chunk's length and type, then width and height

/** The story folder's shots folder. */
export const shotsDir = (storyDir: string): string => path.join(storyDir, 'shots');

/** A PNG's width and height from its header, or null when the bytes are not a PNG or are not the size a shot may be. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  const isPng =
    bytes.length >= IHDR_END &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.toString('latin1', 12, 16) === 'IHDR';
  if (!isPng || bytes.length > SHOT_LIMITS.bytes) {
    return null;
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const fits = width > 0 && height > 0;
  return fits && width <= SHOT_LIMITS.viewport.width && height <= SHOT_LIMITS.maxHeight
    ? { width, height }
    : null;
}

/**
 * The shot `name` of the story at `dir`, as the route answers it: null when there is no such shot, the name is not one a shot
 * has, the file is a link (never followed) or not a PNG of a size a shot may be.
 */
export function readShot(dir: string, name: string): ShotData | null {
  if (!SHOT_NAME.test(name)) {
    return null;
  }
  const file = path.join(shotsDir(dir), name);
  try {
    if (!lstatSync(shotsDir(dir)).isDirectory() || !lstatSync(file).isFile()) {
      return null;
    }
    const bytes = readFileSync(file);
    return pngSize(bytes) ? { mime: 'image/png', data: bytes.toString('base64') } : null;
  } catch {
    return null; // not there
  }
}

/** Copies the PNG at `source` into the story's shots/ as `name`; throws, saying why, when it is not one a shot may be. */
export function addShot(
  dir: string,
  source: string,
  name: string,
): { file: string; width: number; height: number } {
  if (!SHOT_NAME.test(name)) {
    throw new Error(
      `"${name}" is not a shot name: lower-case letters, digits and hyphens, then .png`,
    );
  }
  const size = pngSize(readFileSync(source));
  if (!size) {
    throw new Error(
      `${source} is not a PNG of a size a shot may be (at most ${SHOT_LIMITS.viewport.width} wide, ${SHOT_LIMITS.maxHeight} tall, ${SHOT_LIMITS.bytes} bytes)`,
    );
  }
  ensureDir(shotsDir(dir));
  copyFileAtomic(source, path.join(shotsDir(dir), name));
  return { file: name, ...size };
}

/** The optional fields of a shot, as chapters.json holds them: left out when they say nothing. */
function optionalOf(shot: Partial<ChapterShot>): Partial<ChapterShot> {
  const refs = Array.isArray(shot.refs) ? shot.refs.map(String) : [];
  return {
    ...(shot.url ? { url: String(shot.url) } : {}),
    ...(refs.length ? { refs } : {}),
    ...(shot.at ? { at: String(shot.at) } : {}),
  };
}

/** A shot's text fields as chapters.json holds them, normalized. */
const textOf = (shot: Partial<ChapterShot>) => ({
  caption: String(shot.caption ?? '')
    .trim()
    .slice(0, SHOT_LIMITS.caption),
  source: shot.source === 'local-stack' ? ('local-stack' as const) : ('mocks' as const),
});

/** A shot as chapters.json holds it, normalized; null for one with no id or with a file name a shot cannot have. */
export function shotOf(shot: Partial<ChapterShot> | null | undefined): ChapterShot | null {
  const id = String(shot?.id ?? '').trim();
  const file = String(shot?.file ?? '');
  if (!shot || !id || !SHOT_NAME.test(file)) {
    return null;
  }
  return {
    id,
    file,
    ...textOf(shot),
    width: Number(shot.width) || 0,
    height: Number(shot.height) || 0,
    ...optionalOf(shot),
  };
}

/** A chapter's `shots` from chapters.json as the field `chaptersOf` adds: normalized, and left out when there are none. */
export function shotsField(raw: unknown): { shots?: ChapterShot[] } {
  const shots = (Array.isArray(raw) ? raw : [])
    .map(shotOf)
    .filter((shot): shot is ChapterShot => shot !== null);
  return shots.length ? { shots } : {};
}

/** The part of a plan chapter the shots checks read (chapters.ts's PlanChapter has it, which this file does not import: it imports this one). */
interface ShotsOfChapter {
  shots?: unknown;
  refs?: { id?: unknown }[];
}

/** A shot's `refs`: a list, each naming a ref the chapter has. */
function refProblems(refs: unknown, says: string, refIds: Set<string>): string[] {
  if (refs === undefined) {
    return [];
  }
  if (!Array.isArray(refs)) {
    return [`${says} refs must be a list`];
  }
  return refs
    .filter((ref) => !refIds.has(String(ref)))
    .map((ref) => `${says} shows ref "${ref}", which the chapter does not have`);
}

/** What is wrong with one shot, one line each: an id that is not a slug or is used twice, a bad file name, a ref the chapter lacks. */
function shotProblems(
  shot: Partial<ChapterShot>,
  says: string,
  ids: Set<string>,
  refIds: Set<string>,
) {
  const id = String(shot?.id ?? '');
  const problems = [
    REF_ID.test(id) ? null : `${says} is not an id (lower-case letters, digits and hyphens)`,
    ids.has(id) ? `${says} is used twice` : null,
    SHOT_NAME.test(String(shot?.file ?? '')) ? null : `${says} has a file name no shot has`,
    ...refProblems(shot?.refs, says, refIds),
  ];
  ids.add(id);
  return problems.filter((line): line is string => line !== null);
}

/** A line for each shot of the chapter whose file is not in the story's shots/ (or is no PNG a shot may be). */
function missingShotFiles(shots: Partial<ChapterShot>[], num: number, dir: string): string[] {
  return shots
    .filter((shot) => SHOT_NAME.test(String(shot?.file ?? '')))
    .filter((shot) => readShot(dir, String(shot.file)) === null)
    .map(
      (shot) =>
        `chapter ${num}: shot "${shot.id ?? ''}" has no file shots/${shot.file} in the story folder`,
    );
}

/**
 * What is wrong with the chapter's `shots`, one line each: not a list, too many, and each shot's own problems. With `dir`
 * (the story's folder) a shot whose file is missing there is a problem too.
 */
export function chapterShotProblems(chapter: ShotsOfChapter, num: number, dir?: string): string[] {
  const shots = chapter.shots as Partial<ChapterShot>[] | undefined;
  if (shots === undefined) {
    return [];
  }
  if (!Array.isArray(shots)) {
    return [`chapter ${num}: shots must be a list`];
  }
  const refIds = new Set((chapter.refs || []).map((ref) => String(ref.id ?? '')));
  const ids = new Set<string>();
  const tooMany =
    shots.length > SHOT_LIMITS.perChapter
      ? [`chapter ${num} has ${shots.length} shots, at most ${SHOT_LIMITS.perChapter}`]
      : [];
  return [
    ...tooMany,
    ...shots.flatMap((shot) =>
      shotProblems(shot, `chapter ${num}: shot "${shot?.id ?? ''}"`, ids, refIds),
    ),
    ...(dir ? missingShotFiles(shots, num, dir) : []),
  ];
}

/** What is wrong with the story's shots as a whole: more than SHOT_LIMITS.perStory. */
export function storyShotProblems(chapters: ShotsOfChapter[]): string[] {
  const total = chapters.reduce(
    (sum, chapter) => sum + (Array.isArray(chapter.shots) ? chapter.shots.length : 0),
    0,
  );
  return total > SHOT_LIMITS.perStory
    ? [`the story has ${total} shots, at most ${SHOT_LIMITS.perStory}`]
    : [];
}

/** Deletes the files in the story's shots/ that no chapter's `shots` names (a retold or dropped shot); a named file stays. */
export function sweepOrphanShots(dir: string, chapters: ShotsOfChapter[]): void {
  const named = new Set(
    chapters.flatMap((chapter) =>
      Array.isArray(chapter.shots) ? chapter.shots.map((shot) => String(shot?.file ?? '')) : [],
    ),
  );
  const folder = shotsDir(dir);
  for (const name of fileNamesIn(folder)) {
    if (!named.has(name)) {
      removeFile(path.join(folder, name));
    }
  }
}

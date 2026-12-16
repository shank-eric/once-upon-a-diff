/**
 * Finding and loading stories.
 *
 * A story is a folder holding chapters.json (once-upon's format) and a
 * meta.json saying what it is a story of. The bridge only reads story
 * folders. What it records (viewed files, notes, position, the panel's step)
 * goes under <home>/state/<story id>/.
 *
 * A story lives in one place (placement.ts), and stories.json says where: it is
 * the only map from a story id to its folder, so a folder the index does not name
 * is not served (`doctor --fix` indexes a home folder it finds).
 */
import path from 'node:path';
import { readJsonCached, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { readIndex } from './placement.ts';
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import { isServableStoryDir, readMeta, storyVersion } from './meta.ts';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { storyData } from './story-data.ts';
import type { StoryData } from '@once-upon-a-diff/contracts/types';

/** What `list` says of one story: its meta's headline fields, its folder, and its version. */
function entryOf(id: string, dir: string) {
  const meta = readMeta(dir);
  return {
    id,
    kind: meta.kind,
    title: meta.title,
    repo: meta.repo || null,
    number: meta.number || null,
    url: meta.url || null,
    head_ref: typeof meta.head_ref === 'string' ? meta.head_ref : null,
    /** a local story's: its checkout, the branch, and the turn it is the story of (a story the retired turn capture left, which the inbox skips) */
    repo_path: typeof meta.repo_path === 'string' ? meta.repo_path : null,
    branch: typeof meta.branch === 'string' ? meta.branch : null,
    turn: typeof meta.turn === 'string' ? meta.turn : null,
    card: typeof meta.card === 'string' ? meta.card : null,
    dir,
    version: storyVersion(dir),
  };
}

export class StoryStore {
  declare home: string;
  constructor({ home }: { home: string }) {
    this.home = home;
  }

  /** [{id, dir}] in priority order, ids unique. */
  dirs(): { id: string; dir: string }[] {
    const seen = new Map<string, string>();
    const add = (dir: string) => {
      const id = path.basename(dir);
      if (!seen.has(id) && isServableStoryDir(this.home, id, dir)) {
        seen.set(id, dir);
      }
    };
    for (const dir of Object.values(readIndex(this.home))) {
      if (typeof dir === 'string') {
        add(dir);
      }
    }
    return [...seen].map(([id, dir]) => ({ id, dir }));
  }

  dirOf(id: string): string | null {
    if (!STORY_ID_RE.test(String(id))) {
      return null;
    }
    const hit = this.dirs().find((candidate) => candidate.id === id);
    return hit ? hit.dir : null;
  }

  list() {
    return this.dirs().map(({ id, dir }) => entryOf(id, dir));
  }

  /** One story's list entry, or null when the id isn't a story (the cost of one story, not of all of them). */
  get(id: string) {
    const hit = STORY_ID_RE.test(String(id)) ? this.dirs().find((one) => one.id === id) : null;
    return hit ? entryOf(hit.id, hit.dir) : null;
  }

  /** The newest GitHub story for owner/repo#number. Repo names compare case-insensitively, as GitHub's do. */
  find(repo: string, number: number | string) {
    const want = String(repo).toLowerCase();
    const hits = this.list().filter(
      (story) =>
        story.kind === 'github' &&
        String(story.repo).toLowerCase() === want &&
        Number(story.number) === Number(number),
    );
    hits.sort((first, second) => Number(second.version) - Number(first.version));
    return hits[0] || null;
  }

  readState<T>(id: string, name: string, fallback: T): T | null {
    return readJsonCached<T>(stateFile(this.home, id, name), fallback);
  }
  writeState(id: string, name: string, value: unknown): void {
    writeJsonAtomic(stateFileToWrite(this.home, id, name), value);
  }

  /** The story as the panel takes it (the overlay's data), plus the diff and bridge state for a local story. */
  load(id: string): StoryData | null {
    const dir = this.dirOf(id);
    return dir ? storyData(this, id, dir) : null;
  }
}

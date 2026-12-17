import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import type { WorktreeFacts } from '../worktree-facts.ts';

const fileOf = (home: string): string => path.join(home, 'worktrees.json');

/** What an earlier bridge saw of clean or dirty is not an answer until a status confirms it. */
export function loadSavedItems(home: string): WorktreeFacts[] {
  const saved = readJson<{ at?: number; items?: WorktreeFacts[] }>(fileOf(home), {}) || {};
  return (Array.isArray(saved.items) ? saved.items : [])
    .filter((item) => item && typeof item.path === 'string' && typeof item.main === 'string')
    .map((item) => ({ ...item, modified: null, untracked: null, loaded: true }));
}

export function saveItems(home: string, finishedAt: number | null, items: WorktreeFacts[]): void {
  try {
    ensureDir(home);
    writeJsonAtomic(fileOf(home), { at: finishedAt, items });
  } catch {
    /* a convenience */
  }
}

import { plural } from '@once-upon-a-diff/terms/text';
import { BY_FOLDER } from './local-story-tell.ts';

const WORKSPACE_FOLDERS = ['apps', 'libs', 'packages', 'tools', 'services'];
/** A file's group: its package in a monorepo (apps/x), else its top-level folder, else (root). */
function groupOf(rel: string): string {
  const parts = rel.split('/');
  if (parts.length > 2 && WORKSPACE_FOLDERS.includes(parts[0])) {
    return parts.slice(0, 2).join('/');
  }
  return parts.length > 1 ? parts[0] : '(root)';
}

/** One chapter per top-level folder: a starting point until a real story is written. */
export function defaultChapters(rels: string[], title: string | undefined) {
  const groups = new Map<string, string[]>();
  for (const rel of rels) {
    const key = groupOf(rel);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(rel);
  }
  const chapters = [...groups].map(([key, files], i) => ({
    title: `Chapter ${i + 1}: ${key}`,
    summary: `${plural(files.length, 'file')} under ${key}.`,
    narrative: '',
    files,
  }));
  return {
    mode: BY_FOLDER,
    title,
    overview: `No story has been told for these commits, so this is the diff by folder. Build story on the board tells one; Create pull request or Push here needs no Approve.`,
    chapters,
  };
}

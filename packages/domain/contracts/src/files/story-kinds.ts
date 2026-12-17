/* an unknown kind stays in the file; written under a lock (stories/src/placement.ts) */
/** What a story was made as: a pull request's (`github`) or a branch's before any PR (`local`). */
export type StoryKind = 'github' | 'local';
export type StoryKinds = Record<string, StoryKind>;

/** The kinds the file holds, or null when it is not an object. */
export function readStoryKinds(value: unknown): StoryKinds | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return Object.fromEntries(
    Object.entries(value).filter(([, kind]) => kind === 'github' || kind === 'local'),
  ) as StoryKinds;
}

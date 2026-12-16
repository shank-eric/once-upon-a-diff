/*
 * The story's files in the store (store.ts): the changes that touch one file or the story's local part, which actions.ts and the
 * pieces it is made of (expand-actions.ts, jump-actions.ts) share.
 */
import { store, storyOf, type LocalState } from '/assets/local/store.ts';
import type { LocalFile, LocalStory } from '/assets/types.ts';

export const patchLocal = (patch: Partial<LocalStory>) =>
  store.set((state) => {
    const story = storyOf(state);
    return { story: { ...story, local: { ...story.local, ...patch } } };
  });

export const patchFile = (rel: string, patch: Partial<LocalFile>) =>
  patchLocal({
    files: storyOf().local.files.map((file) => (file.rel === rel ? { ...file, ...patch } : file)),
  });

export const fileByRel = (rel: string | null) =>
  storyOf().local.files.find((file) => file.rel === rel);

export const isFolded = (state: LocalState, file: LocalFile) =>
  state.folds[file.rel] ?? file.viewed;

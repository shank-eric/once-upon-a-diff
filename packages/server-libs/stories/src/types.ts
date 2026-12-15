/*
 * What a story folder says it is (meta.json), and the story a call is about. Types only. The story and the answers the
 * panel takes are in @once-upon-a-diff/contracts/types.
 */
import type { StoryKind } from '@once-upon-a-diff/contracts/files/story-kinds';
import type { LocalCommit } from '@once-upon-a-diff/contracts/types';

/** A story folder's meta.json (readMeta fills in kind, title and a PR's url). */
export interface StoryMeta {
  kind: StoryKind;
  title?: string;
  // a PR story
  repo?: string | null;
  number?: number | null;
  url?: string | null;
  pr_title?: string;
  /** the PR author's login, from pr.json when the story was published */
  pr_author?: string | null;
  head_oid?: string | null;
  head_ref?: string | null;
  /** the once-upon folder it was published from */
  source?: string | null;
  // a local story
  repo_path?: string;
  /** the repo's main checkout, from git's common dir at tell time: where reads go when the worktree is gone */
  checkout?: string | null;
  base?: string;
  head?: string;
  base_oid?: string | null;
  /**
   * The commits the story's chapters were told over (set when a told plan passes the gate, kept when the diff is remade
   * for a moved branch), so a local story can say what changed since: head_oid and base_oid follow the checkout.
   */
  told_head_oid?: string | null;
  told_base_oid?: string | null;
  branch?: string | null;
  /** the card this local story is told for, recorded when it is told (core's recordStoryCard) */
  card?: string | null;
  commits?: LocalCommit[];
  /** when the story was told (`once-upon local`, a rebuild), not when its diff was last refreshed (`updated_at`) */
  built_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

/** A local story's meta.json: the checkout and the range it diffs. */
export type LocalMeta = StoryMeta & {
  kind: 'local';
  repo_path: string;
  base: string;
  head: string;
};

/** What inbox entries say about a story, with the repo for `wait --repo`. */
export interface StoryRef {
  story: string;
  kind: StoryMeta['kind'];
  title: string | undefined;
  repo: string | null;
}

/** The story a /api/stories/<id>/... call is about. sub is the path's last part, when there is one. */
export interface ServedStory {
  id: string;
  dir: string;
  meta: StoryMeta;
  ref: StoryRef;
  sub?: string;
}

/** What story code reads of a story store: the bridge's home and a story's state files. StoryStore is the one implementation. */
export interface StoryStateReader {
  home: string;
  readState<T>(id: string, name: string, fallback: T): T | null;
}

import path from 'node:path';
import { FULL_SHA_RE } from '@once-upon-a-diff/terms/patterns';
import { followsHead } from './local-diff.ts';
import { isCardId } from './meta.ts';
import type { LocalMeta, StoryMeta } from './types.ts';

/**
 * What names a local story's head: the branch when --head names it (or is HEAD), else the head itself. A commit stays its
 * own story, by its first nine characters when it is a full sha, so it never takes over the default story of the branch it
 * happens to tip.
 */
export function shownHead(head: string, branch: string | null | undefined): string {
  const named = head === 'HEAD' || head.replace(/^refs\/heads\//, '') === branch;
  return (named && branch) || (FULL_SHA_RE.test(head) ? head.slice(0, 9) : head);
}

function keptTold(old: Partial<StoryMeta>): Partial<LocalMeta> {
  return {
    ...(old.told_head_oid ? { told_head_oid: old.told_head_oid } : {}),
    ...(old.told_base_oid ? { told_base_oid: old.told_base_oid } : {}),
  };
}

function titleOf(
  title: string | null | undefined,
  old: Partial<StoryMeta>,
  range: { name: string; base: string; shown: string; branch: string | null | undefined },
): string {
  const { name, base, shown, branch } = range;
  return (
    title ||
    (old.title as string | undefined) ||
    `${name}: ${base}..${shown}${branch ? ` (${branch})` : ''}`
  );
}

/** The meta a local story is (re)written with: the range, and what an earlier telling of the same range keeps. */
export function freshLocalMeta({
  top,
  origin,
  checkout,
  base,
  head,
  branch,
  shown,
  title,
  old,
}: {
  top: string;
  /** owner/name from the checkout's remote, recorded so the story joins its card without a lookup */
  origin: string | null;
  checkout: string;
  base: string;
  head: string;
  branch: string | null | undefined;
  shown: string;
  title?: string | null;
  old: Partial<StoryMeta>;
}): LocalMeta {
  const name = path.basename(top);
  // a story over HEAD keeps its commits when told again (refreshLocal follows the checkout). A pinned one is told again to
  // take the tips as they are now, so its stored commits are dropped and refreshLocal pins the new ones.
  const sameRange =
    old.repo_path === top && old.base === base && old.head === head && followsHead({ head });
  const repo = origin ?? old.repo; // a retell from a checkout with no remote keeps the repo an earlier telling recorded
  return {
    kind: 'local',
    repo_path: top,
    ...(repo ? { repo } : {}),
    checkout,
    repo_name: name,
    base,
    head,
    branch,
    base_oid: sameRange ? old.base_oid : null,
    head_oid: sameRange ? old.head_oid : null, // null makes the diff get remade
    ...keptTold(old),
    ...(isCardId(old.card) ? { card: old.card } : {}),
    built_at: new Date().toISOString(), // a publish or a rebuild: refreshLocal keeps it, so a moved HEAD is not one
    title: titleOf(title, old, { name, base, shown, branch }),
  };
}

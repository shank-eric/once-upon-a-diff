/**
 * Local mode: a story over a local commit range instead of a GitHub PR. The
 * story lives in the checkout (or worktree) it diffs, at <top>/.once-upon/<id>/,
 * kept out of git by .git/info/exclude (placement.ts). The folder holds meta.json (repo, refs), local.diff (remade whenever the
 * refs move) and chapters.json in once-upon's format, so the same panel and
 * the same chapters work on either, and anchors.json (anchors.ts), the line of text each ref was told over.
 */
import { slug } from '@once-upon-a-diff/terms/ids';
import { existsSync, readFileSync } from 'node:fs';
import {
  readJson,
  readJsonCached,
  writeJsonAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import path from 'node:path';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import {
  topLevel,
  revParse,
  branchOfRef,
  mergeBase,
  defaultBranchRefOf,
} from '@once-upon-a-diff/adapters/git';
import { originTipOf, readPushed, writePushed } from './pushed.ts';
import { parseUnifiedDiff } from './diff.ts';
import { refreshLocal, followsHead } from './local-diff.ts';
import { entryOf } from './chapters.ts';
import { indexStory, mainCheckout, readIndex, storyDirFor } from './placement.ts';
import { repoOfCheckout, seenCheckout } from '@once-upon-a-diff/foundation/repos';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { defaultChapters } from './default-chapters.ts';
import { noteSkeleton } from './skeleton.ts';
import { freshLocalMeta, shownHead } from './local-story-meta.ts';
import { BY_FOLDER, STORYLESS_FILE, folderRestorer, tellChapters } from './local-story-tell.ts';
import type { VetInput } from './local-story-tell.ts';
import type { LocalMeta, StoryMeta } from './types.ts';
import type { Plan, PlanChapter } from './chapters.ts';

export type { VetInput } from './local-story-tell.ts';

/** Whether a plan is the by-folder fallback with no chapter told. */
const untold = (plan: Plan | null): boolean =>
  plan?.mode === BY_FOLDER &&
  !(plan.chapters || []).some((chapter) => String(chapter.narrative || '').trim());

/**
 * Whether the story served from `dir` is a storyless review (no Approve: Push or Create pull request is the approval).
 * Only Review marks one, and the mark counts only while the story is still pinned to the sha Review pinned it to (a
 * branch's name, not HEAD) and is the by-folder fallback with no chapter told. Chapters published over it clear the mark
 * (createLocalStory), and a mark left from an older Review (a reused branch name, a story made again by hand) is ignored.
 */
export function isStoryless(dir: string): boolean {
  const mark = readJson<{ head_oid?: unknown }>(path.join(dir, STORYLESS_FILE), null);
  const meta = readJsonCached<Partial<LocalMeta>>(path.join(dir, 'meta.json'), null);
  return (
    !!mark &&
    !!meta &&
    typeof mark.head_oid === 'string' &&
    mark.head_oid === meta.head_oid &&
    typeof meta.head === 'string' &&
    !followsHead({ head: meta.head }) &&
    untold(readJsonCached<Plan>(path.join(dir, 'chapters.json'), null))
  );
}

/**
 * Makes or refreshes a local story. `vet({id, meta, diff, before, after})`, when given, sees the new chapters (from
 * `chapters`) and the ones they replace before they're written: it throws to refuse them, or returns the chapters to
 * write instead (null writes them as they are). The written chapters go back to `chapters` too, so a later run keeps them.
 * Chapters are refused as the build refuses a plan: a file in no chapter, a chapter's file not in the diff, a file left
 * partial, hunks no chapter tells.
 */
export function createLocalStory({
  home,
  repo,
  base,
  head = 'HEAD',
  chapters,
  id,
  title,
  vet = null,
  allowMissing = false,
  allowUncovered = false,
}: {
  home: string;
  repo: string;
  base: string;
  head?: string;
  chapters?: string | null;
  id?: string | null;
  title?: string | null;
  vet?: ((input: VetInput) => Plan | null) | null;
  /** `chapters` is refused as the build refuses a plan (gate.ts); these let a misplaced file, or hunks no chapter tells, through */
  allowMissing?: boolean;
  allowUncovered?: boolean;
}) {
  const top = topLevel(repo);
  revParse(top, base); // fail early on a bad ref
  revParse(top, head);
  // the branch --head names (the checkout's only when it is HEAD), so Create pull request pushes the story's branch
  const { branch, ambiguous } = branchOfRef(top, head);
  const shown = shownHead(head, branch);
  const storyId = validStoryId(id || slug(`local-${path.basename(top)}-${shown}`));
  const dir = storyFolder(home, storyId);
  const origin = repoOfCheckout(top);
  const checkout = mainCheckout(top); // git's own record of the main checkout, not a name or path match
  if (origin) {
    seenCheckout(home, origin, checkout);
  }
  const metaFile = path.join(dir, 'meta.json');
  const old: Partial<StoryMeta> = existsSync(metaFile)
    ? JSON.parse(readFileSync(metaFile, 'utf8'))
    : {};
  const meta = freshLocalMeta({ top, origin, checkout, base, head, branch, shown, title, old });
  const restore = folderRestorer(dir);
  writeJsonAtomic(metaFile, meta);
  const refreshed = refreshLocal(dir, meta);

  const diff = parseUnifiedDiff(readFileSync(path.join(dir, 'local.diff'), 'utf8'));
  const rels = [...diff.keys()];
  const gate = { allowMissing, allowUncovered };
  const chaptersFile = path.join(dir, 'chapters.json');
  const expanded = chapters
    ? tellAndRecord({
        home,
        top,
        dir,
        chapters,
        id: storyId,
        refreshed,
        diff,
        vet,
        gate,
        branch,
        old,
        restore,
      })
    : 0; // hunk ids of `chapters` made into refs
  if (!existsSync(chaptersFile)) {
    writeJsonAtomic(chaptersFile, defaultChapters(rels, meta.title));
  }

  const plan: Plan = JSON.parse(readFileSync(chaptersFile, 'utf8'));
  noteSkeleton(dir, plan);
  indexStory(home, storyId, dir);
  return { id: storyId, dir, ...placementOf(plan, rels, diff), expanded, ambiguous };
}

/** Tells `chapters` into the folder, and notes origin's tip when this telling moves the story. A refusal restores the folder and throws on. */
function tellAndRecord({
  home,
  top,
  branch,
  old,
  restore,
  ...told
}: Parameters<typeof tellChapters>[0] & {
  home: string;
  top: string;
  branch: string | null | undefined;
  old: Partial<StoryMeta>;
  restore: () => void;
}): number {
  try {
    const expanded = tellChapters(told);
    // origin as it is now: a push counts as approval only when it moves off this (a retell at the same head keeps it)
    if (branch && (!readPushed(home, told.id) || old.told_head_oid !== told.refreshed.head_oid)) {
      writePushed(home, told.id, originTipOf(top, branch));
    }
    return expanded;
  } catch (error) {
    restore(); // any refusal (the plan, a vet, the gate) leaves the folder as it was
    throw error;
  }
}

function validStoryId(id: string): string {
  if (!STORY_ID_RE.test(id)) {
    throw new Error(`bad story id: ${id}`);
  }
  return id;
}

/** The story lives in the home, so it outlives the worktree; one indexed in a checkout by an earlier telling stays there until `doctor --fix` moves it. */
function storyFolder(home: string, id: string): string {
  const indexed = readIndex(home)[id];
  return indexed && existsSync(indexed) ? indexed : storyDirFor(home, id, { kind: 'local' });
}

function placementOf(plan: Plan, rels: string[], diff: Map<string, DiffFile>) {
  const placed = new Set(
    (plan.chapters || []).flatMap((chapter: PlanChapter) =>
      (chapter.files || []).map((e) => entryOf(e).rel),
    ),
  );
  return {
    files: rels.length,
    chapters: (plan.chapters || []).length,
    unplaced: rels.filter((rel) => !placed.has(rel)),
    unknown: [...placed].filter((rel) => !diff.has(rel)),
  };
}

/**
 * A storyless review of a branch (the board's Review): a by-folder local story over the commits the branch has beyond
 * origin's default branch (else the local main or master), so the page has its diff and Create pull request. The base
 * is their merge-base as a sha (a local story's base is a merge-base anyway, local-diff.ts); the head is the branch's name, so the story records the branch. Told again, it refreshes the same story.
 */
export function reviewBranch({
  home,
  path: dir,
  branch,
}: {
  home: string;
  path: string;
  branch: string;
}) {
  const top = topLevel(dir);
  const target = defaultBranchRefOf(top)?.ref;
  if (!target) {
    throw new Error('no default branch to compare the branch with');
  }
  const base = mergeBase(top, target, `refs/heads/${branch}`);
  if (base === revParse(top, `refs/heads/${branch}`)) {
    throw new Error(`${branch} has no commits of its own to review`);
  }
  const made = createLocalStory({ home, repo: top, base, head: branch });
  // a story already told under this id stays a story; else the mark names the sha it is pinned to now
  const pinned = readJson<Partial<LocalMeta>>(path.join(made.dir, 'meta.json'), null)?.head_oid;
  if (pinned && untold(readJson<Plan>(path.join(made.dir, 'chapters.json'), null))) {
    writeJsonAtomic(path.join(made.dir, STORYLESS_FILE), {
      at: new Date().toISOString(),
      head_oid: pinned,
    });
  }
  return made;
}

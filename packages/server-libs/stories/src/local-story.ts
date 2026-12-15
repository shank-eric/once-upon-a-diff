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
  copyFileAtomic,
  readJson,
  readJsonCached,
  writeFileAtomic,
  writeJsonAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import path from 'node:path';
import { FULL_SHA_RE, STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import {
  topLevel,
  revParse,
  branchOfRef,
  mergeBase,
  defaultBranchRefOf,
} from '@once-upon-a-diff/adapters/git';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import { originTipOf, readPushed, writePushed } from './pushed.ts';
import { parseUnifiedDiff } from './diff.ts';
import { refreshLocal, followsHead } from './local-diff.ts';
import { entryOf } from './chapters.ts';
import { indexStory, mainCheckout, readIndex, storyDirFor } from './placement.ts';
import { anchorsFor, readAnchors, writeAnchors } from './anchors.ts';
import { repoOfCheckout, seenCheckout } from '@once-upon-a-diff/foundation/repos';
import { plural } from '@once-upon-a-diff/terms/text';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { noteSkeleton } from './skeleton.ts';
import { readyPlan } from './validate.ts';
import { sweepOrphanShots } from './story-shots.ts';
import { gateCheck, gateRefusal } from './gate.ts';
import { expandHunksForPublish } from './hunk-ids.ts';
import { isCardId } from './meta.ts';
import type { LocalMeta, StoryMeta } from './types.ts';
import type { Plan, PlanChapter } from './chapters.ts';

/** What vet sees: the story, its diff, and the chapters before and after. */
export interface VetInput {
  id: string;
  meta: StoryMeta;
  diff: Map<string, DiffFile>;
  before: Plan;
  after: Plan;
}

const WORKSPACE_FOLDERS = ['apps', 'libs', 'packages', 'tools', 'services'];
/** A file's group: its package in a monorepo (apps/x), else its top-level folder, else (root). */
function groupOf(rel: string): string {
  const parts = rel.split('/');
  if (parts.length > 2 && WORKSPACE_FOLDERS.includes(parts[0])) {
    return parts.slice(0, 2).join('/');
  }
  return parts.length > 1 ? parts[0] : '(root)';
}

const BY_FOLDER = 'by-folder';
/**
 * Written by Review (reviewBranch) only, next to the story's chapters.json, with the sha it pinned the story to: this
 * story is a storyless review while it is still pinned there.
 */
const STORYLESS_FILE = 'storyless.json';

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
/** the files a told-again publish writes before its gate can refuse it */
const REFUSAL_RESTORES = [
  'meta.json',
  'anchors.json',
  'local.diff',
  'local-w.diff',
  STORYLESS_FILE,
  'chapters.json',
];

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

/** One chapter per top-level folder: a starting point until a real story is written. */
function defaultChapters(rels: string[], title: string | undefined) {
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
  const name = path.basename(top);
  const shown = shownHead(head, branch);
  id = id || slug(`local-${name}-${shown}`);
  if (!STORY_ID_RE.test(id)) {
    throw new Error(`bad story id: ${id}`);
  }
  // the story lives in the home, so it outlives the worktree; one indexed in a checkout by an earlier telling stays there
  // until `doctor --fix` moves it
  const indexed = readIndex(home)[id];
  const dir = indexed && existsSync(indexed) ? indexed : storyDirFor(home, id, { kind: 'local' });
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
  const chaptersFile = path.join(dir, 'chapters.json');
  let expanded = 0; // hunk ids of `chapters` made into refs
  if (chapters) {
    try {
      expanded = tellChapters({
        dir,
        chapters,
        id,
        refreshed,
        diff,
        vet,
        gate: { allowMissing, allowUncovered },
      });
      // origin as it is now: a push counts as approval only when it moves off this (a retell at the same head keeps it)
      if (branch && (!readPushed(home, id) || old.told_head_oid !== refreshed.head_oid)) {
        writePushed(home, id, originTipOf(top, branch));
      }
    } catch (error) {
      restore(); // any refusal (the plan, a vet, the gate) leaves the folder as it was
      throw error;
    }
  }
  if (!existsSync(chaptersFile)) {
    writeJsonAtomic(chaptersFile, defaultChapters(rels, meta.title));
  }

  const plan: Plan = JSON.parse(readFileSync(chaptersFile, 'utf8'));
  noteSkeleton(dir, plan);
  indexStory(home, id, dir);
  const placed = new Set(
    (plan.chapters || []).flatMap((chapter: PlanChapter) =>
      (chapter.files || []).map((e) => entryOf(e).rel),
    ),
  );
  return {
    id,
    dir,
    files: rels.length,
    chapters: (plan.chapters || []).length,
    expanded,
    unplaced: rels.filter((rel) => !placed.has(rel)),
    unknown: [...placed].filter((rel) => !diff.has(rel)),
    ambiguous,
  };
}

/**
 * What names a local story's head: the branch when --head names it (or is HEAD), else the head itself. A commit stays its
 * own story, by its first nine characters when it is a full sha, so it never takes over the default story of the branch it
 * happens to tip.
 */
function shownHead(head: string, branch: string | null | undefined): string {
  const named = head === 'HEAD' || head.replace(/^refs\/heads\//, '') === branch;
  return (named && branch) || (FULL_SHA_RE.test(head) ? head.slice(0, 9) : head);
}

/** The meta a local story is (re)written with: the range, and what an earlier telling of the same range keeps. */
function freshLocalMeta({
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
    // what the chapters were told over stays through a told-again with no chapters (a refused one never takes a new one)
    ...(old.told_head_oid ? { told_head_oid: old.told_head_oid } : {}),
    ...(old.told_base_oid ? { told_base_oid: old.told_base_oid } : {}),
    ...(isCardId(old.card) ? { card: old.card } : {}),
    built_at: new Date().toISOString(), // a publish or a rebuild: refreshLocal keeps it, so a moved HEAD is not one
    title:
      title ||
      (old.title as string | undefined) ||
      `${name}: ${base}..${shown}${branch ? ` (${branch})` : ''}`,
  };
}

/** A refused `chapters` leaves the story folder as it was: the returned function puts back what the told-again steps write. */
function folderRestorer(dir: string): () => void {
  const kept = REFUSAL_RESTORES.map((name) => {
    const file = path.join(dir, name);
    return { file, text: existsSync(file) ? readFileSync(file, 'utf8') : null };
  });
  return () => {
    for (const { file, text } of kept) {
      if (text === null) {
        removeFile(file);
      } else {
        writeFileAtomic(file, text);
      }
    }
  };
}

/**
 * Checks and writes the chapters file handed in (the refusals throw; the caller restores the folder). Returns how many hunk
 * ids were made into refs.
 */
function tellChapters({
  dir,
  chapters,
  id,
  refreshed,
  diff,
  vet,
  gate,
}: {
  dir: string;
  chapters: string;
  id: string;
  refreshed: LocalMeta;
  diff: Map<string, DiffFile>;
  vet: ((input: VetInput) => Plan | null) | null;
  gate: { allowMissing: boolean; allowUncovered: boolean };
}): number {
  const metaFile = path.join(dir, 'meta.json');
  const chaptersFile = path.join(dir, 'chapters.json');
  removeFile(path.join(dir, STORYLESS_FILE)); // told: a story now, with Approve before Push
  const after: Plan = JSON.parse(readFileSync(path.resolve(chapters), 'utf8'));
  // chapters handed in are a told story: a by-folder mode carried over from the fallback (a rebuild starting from the
  // served chapters.json) would skip the being-written check, so it is dropped
  const carried = after.mode === BY_FOLDER;
  if (carried) {
    delete after.mode;
  }
  const before: Plan = existsSync(chaptersFile)
    ? JSON.parse(readFileSync(chaptersFile, 'utf8'))
    : {};
  // a chapter's `hunks` ids become refs first, so a rebuild's vet (and the checks below) read refs
  const { expanded, changed: hunked } = expandHunksForPublish(after, diff);
  const vetted = vet ? vet({ id, meta: refreshed, diff, before, after }) : null;
  // every chapter has a key and its refs (validate.ts); an older story's chapters kept as they were are let through
  const ready = vetted || after;
  const assigned = readyPlan(ready, { diff, served: before, shotsOf: dir });
  const shotsKept = carryShots(ready, before);
  const refusal = gateRefusal(gateCheck(ready, diff, before), gate);
  if (refusal) {
    throw new Error(refusal);
  }
  if (vetted || assigned.length || carried || hunked || shotsKept) {
    writeJsonAtomic(chaptersFile, ready);
    writeJsonAtomic(path.resolve(chapters), ready);
  } else {
    copyFileAtomic(path.resolve(chapters), chaptersFile);
  }
  // what each ref was told over, so a later commit that moves its lines is noticed (anchors.ts); written with a told
  // plan that passed the gate only, so a refusal or telling again with no chapters never takes a new baseline
  writeAnchors(dir, anchorsFor(ready, diff, readAnchors(dir), before));
  sweepOrphanShots(dir, ready.chapters || []);
  // the commits those chapters were told over: what Update and "Since you read it" count from
  if (refreshed.head_oid && refreshed.base_oid) {
    writeJsonAtomic(metaFile, {
      ...readJson<LocalMeta>(metaFile, refreshed),
      told_head_oid: refreshed.head_oid,
      told_base_oid: refreshed.base_oid,
    });
  }
  return expanded;
}

/**
 * A rebuild's plan has no `shots`, so a chapter with the key of a published one that has shots takes them over: the next
 * `story shoot` then shoots again only a chapter whose files changed. True when a chapter took any.
 */
function carryShots(after: Plan, before: Plan): boolean {
  const shotsByKey = new Map(
    (before.chapters ?? [])
      .filter((chapter) => chapter.key && chapter.shots?.length)
      .map((chapter) => [chapter.key, chapter.shots]),
  );
  let carried = false;
  for (const chapter of after.chapters ?? []) {
    const shots = chapter.key && !chapter.shots ? shotsByKey.get(chapter.key) : undefined;
    if (shots) {
      chapter.shots = shots;
      carried = true;
    }
  }
  return carried;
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

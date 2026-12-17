import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import path from 'node:path';
import { parseUnifiedDiff } from '../diff.ts';
import {
  revParse,
  diffText,
  commitsBetween,
  blobText,
  mergeBase,
} from '@once-upon-a-diff/adapters/git';
import type { DiffFile, LocalMoved } from '@once-upon-a-diff/contracts/types';
import type { LocalMeta, StoryMeta } from '../types.ts';
import { checkedMeta } from '../meta.ts';
import { gitDirOf, headRefOf } from '../git-dir.ts';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';

export { localFilesOf } from './files.ts';

export function diffIgnoringWhitespace(dir: string, meta: StoryMeta): Map<string, DiffFile> | null {
  const file = path.join(dir, 'local-w.diff');
  if (!existsSync(file)) {
    if (!meta.repo_path || !meta.base_oid || !meta.head_oid || checkedMeta(dir, meta).problem) {
      return null;
    }
    try {
      writeFileAtomic(
        file,
        diffText(gitDirOf(meta), meta.base_oid, meta.head_oid, { ignoreWhitespace: true }),
      );
    } catch {
      return null;
    }
  }
  return parseUnifiedDiff(readFileSync(file, 'utf8'));
}

/** The story's diff: local.diff, or pr.diff when GitHub doesn't draw it. Null when there's none to draw. */
export function loadDiff(dir: string, meta: StoryMeta): Map<string, DiffFile> | null {
  const file = ['local.diff', 'pr.diff']
    .map((name) => path.join(dir, name))
    .find((candidate) => existsSync(candidate));
  if (!file) {
    return null;
  }
  if (
    meta.kind !== 'local' &&
    file.endsWith('pr.diff') &&
    existsSync(path.join(dir, 'file-map.json'))
  ) {
    return null; // GitHub draws the diff
  }
  return parseUnifiedDiff(readFileSync(file, 'utf8'));
}

/** The biggest file `fileLinesAt` reads, in bytes: a bigger one is refused, as it would not draw well either. */
export const FILE_LINES_MAX_BYTES = 1_000_000;

/** Why `fileLinesAt` has no lines: the file is not one of the diff's, or is gone from the head, binary or too large. */
export class FileLinesRefusal extends Error {
  readonly kind: 'not-in-diff' | 'gone' | 'binary' | 'too-large';
  constructor(kind: FileLinesRefusal['kind']) {
    super(kind);
    this.kind = kind;
  }
}

/** `rel` and the commit must be the story's own (a file of its diff, its `head_oid`), never what the page sent. */
export function fileLinesAt(dir: string, meta: StoryMeta, rel: string): string[] {
  const diff = loadDiff(dir, meta);
  if (!diff?.has(rel) || !meta.repo_path || !meta.head_oid || checkedMeta(dir, meta).problem) {
    throw new FileLinesRefusal('not-in-diff');
  }
  const blob = blobText(gitDirOf(meta), meta.head_oid, rel, FILE_LINES_MAX_BYTES);
  if ('refused' in blob) {
    throw new FileLinesRefusal(blob.refused);
  }
  const lines = blob.text.split('\n');
  if (blob.text.endsWith('\n') || !blob.text) {
    lines.pop();
  }
  return lines;
}

/** the merge-base of its base ref and head, so a base that moved on doesn't show its own commits undone */
export function baseOidOf(repo: string, baseRef: string, headOid: string): string {
  try {
    return mergeBase(repo, baseRef, headOid);
  } catch {
    return revParse(repo, baseRef);
  }
}

/** Whether a story follows its checkout's HEAD (`--head HEAD`, the default) rather than being pinned to the commits it was told over. */
export const followsHead = (meta: Pick<LocalMeta, 'head'>): boolean => meta.head === 'HEAD';

/** Makes the diff of a pinned story that has none; the commits may be gone from the repo, and then there is nothing to draw. */
function writePinnedDiff(dir: string, meta: LocalMeta, baseOid: string, headOid: string): void {
  try {
    writeFileAtomic(path.join(dir, 'local.diff'), diffText(gitDirOf(meta), baseOid, headOid));
  } catch {
    // the commits are gone from the repo: nothing to draw
  }
}

/** A head the base now holds (the branch landed) has the merge-base at itself: the story keeps its range. */
function isUpToDate(meta: LocalMeta, baseOid: string, headOid: string, hasDiff: boolean): boolean {
  if (!hasDiff) {
    return false;
  }
  const sameTips = baseOid === meta.base_oid && headOid === meta.head_oid;
  const landedHead = baseOid === headOid && headOid === meta.head_oid && !!meta.base_oid;
  return sameTips || landedHead;
}

/** A `--head HEAD` story follows the checkout and remakes local.diff when HEAD or base moves; any other is pinned to base_oid/head_oid. */
export function refreshLocal(dir: string, given: LocalMeta): LocalMeta {
  const checked = checkedMeta(dir, given);
  if (checked.problem || checked.meta.kind !== 'local') {
    return checked.meta as LocalMeta; // a bad field is already dropped from it
  }
  const meta = checked.meta as LocalMeta;
  const hasDiff = existsSync(path.join(dir, 'local.diff'));
  if (!followsHead(meta) && meta.base_oid && meta.head_oid) {
    if (!hasDiff) {
      writePinnedDiff(dir, meta, meta.base_oid, meta.head_oid);
    }
    return meta;
  }
  let baseOid;
  let headOid;
  try {
    headOid = revParse(gitDirOf(meta), headRefOf(meta));
    baseOid = baseOidOf(gitDirOf(meta), meta.base, headOid);
  } catch {
    return meta; // repo or ref gone: keep the last diff
  }
  if (isUpToDate(meta, baseOid, headOid, hasDiff)) {
    return meta;
  }
  writeFileAtomic(path.join(dir, 'local.diff'), diffText(gitDirOf(meta), baseOid, headOid));
  removeFile(path.join(dir, 'local-w.diff')); // remade for the new range when Hide whitespace wants it
  const next = {
    ...meta,
    base_oid: baseOid,
    head_oid: headOid,
    commits: commitsBetween(gitDirOf(meta), baseOid, headOid),
    updated_at: new Date().toISOString(),
  };
  writeJsonAtomic(path.join(dir, 'meta.json'), next);
  return next;
}

/** How long a pinned story's moved tips are kept: the page's first burst (pulse, freshness, version, drafts) asks the same question four times. */
const MOVED_KEEP_MS = 2000;
const movedKept = new Map<string, { at: number; moved: LocalMoved | null }>();

/** Forgets the kept answers (a test that moves a branch and asks again at once). */
export const forgetMoved = (): void => movedKept.clear();

export function movedSince(meta: LocalMeta): LocalMoved | null {
  return movedKeptOrNow(meta, false);
}

/** `movedSince` read from git now, never from the kept answer: what a write (Approve) decides on. It refreshes the kept answer. */
export function movedNow(meta: LocalMeta): LocalMoved | null {
  return movedKeptOrNow(meta, true);
}

function movedKeptOrNow(meta: LocalMeta, fresh: boolean): LocalMoved | null {
  if (followsHead(meta) || !meta.base_oid || !meta.head_oid) {
    return null;
  }
  const key = JSON.stringify([meta.repo_path, meta.head, meta.base, meta.base_oid, meta.head_oid]);
  const kept = movedKept.get(key);
  const asked = Date.now();
  if (!fresh && kept && asked - kept.at < MOVED_KEEP_MS) {
    return kept.moved;
  }
  const moved = lookMoved(meta);
  movedKept.set(key, { at: asked, moved });
  return moved;
}

function lookMoved(meta: LocalMeta): LocalMoved | null {
  try {
    const dir = gitDirOf(meta);
    const head = revParse(dir, headRefOf(meta));
    const base = baseOidOf(dir, meta.base, head);
    // a story told before the merge-base stored the base ref's tip: it did not move if that tip has the same merge-base
    const unmoved =
      base === meta.base_oid || (!!meta.base_oid && baseOidOf(dir, meta.base_oid, head) === base);
    if (unmoved && head === meta.head_oid) {
      return null;
    }
    return {
      base_oid: unmoved ? null : base,
      head_oid: head === meta.head_oid ? null : head,
    };
  } catch {
    return null;
  }
}

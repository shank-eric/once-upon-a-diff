import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  copyFileAtomic,
  readJson,
  writeFileAtomic,
  writeJsonAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { anchorsFor, readAnchors, writeAnchors } from '../anchors.ts';
import { gateCheck, gateRefusal } from '../gate.ts';
import { expandHunksForPublish } from '../hunk-ids.ts';
import { sweepOrphanShots } from '../story-shots.ts';
import { readyPlan } from '../validate.ts';
import type { Plan } from '../chapters.ts';
import type { LocalMeta, StoryMeta } from '../types.ts';

/** What vet sees: the story, its diff, and the chapters before and after. */
export interface VetInput {
  id: string;
  meta: StoryMeta;
  diff: Map<string, DiffFile>;
  before: Plan;
  after: Plan;
}

export const BY_FOLDER = 'by-folder';
/**
 * Written by Review (reviewBranch) only, next to the story's chapters.json, with the sha it pinned the story to: this
 * story is a storyless review while it is still pinned there.
 */
export const STORYLESS_FILE = 'storyless.json';

/** the files a told-again publish writes before its gate can refuse it */
const REFUSAL_RESTORES = [
  'meta.json',
  'anchors.json',
  'local.diff',
  'local-w.diff',
  STORYLESS_FILE,
  'chapters.json',
];

/** A refused `chapters` leaves the story folder as it was: the returned function puts back what the told-again steps write. */
export function folderRestorer(dir: string): () => void {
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

function handedInPlan(chapters: string): { after: Plan; carried: boolean } {
  const after: Plan = JSON.parse(readFileSync(path.resolve(chapters), 'utf8'));
  // chapters handed in are a told story: a by-folder mode carried over from the fallback (a rebuild starting from the
  // served chapters.json) would skip the being-written check, so it is dropped
  const carried = after.mode === BY_FOLDER;
  if (carried) {
    delete after.mode;
  }
  return { after, carried };
}

const planChanged = (found: {
  vetted: Plan | null;
  assigned: unknown[];
  carried: boolean;
  hunked: boolean;
  shotsKept: boolean;
}): boolean =>
  !!found.vetted || found.assigned.length > 0 || found.carried || found.hunked || found.shotsKept;

const servedPlan = (chaptersFile: string): Plan =>
  existsSync(chaptersFile) ? JSON.parse(readFileSync(chaptersFile, 'utf8')) : {};

function recordToldCommits(metaFile: string, refreshed: LocalMeta): void {
  if (refreshed.head_oid && refreshed.base_oid) {
    writeJsonAtomic(metaFile, {
      ...readJson<LocalMeta>(metaFile, refreshed),
      told_head_oid: refreshed.head_oid,
      told_base_oid: refreshed.base_oid,
    });
  }
}

/**
 * Checks and writes the chapters file handed in (the refusals throw; the caller restores the folder). Returns how many hunk
 * ids were made into refs.
 */
export function tellChapters({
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
  const chaptersFile = path.join(dir, 'chapters.json');
  removeFile(path.join(dir, STORYLESS_FILE)); // told: a story now, with Approve before Push
  const { after, carried } = handedInPlan(chapters);
  const before = servedPlan(chaptersFile);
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
  if (planChanged({ vetted, assigned, carried, hunked, shotsKept })) {
    writeJsonAtomic(chaptersFile, ready);
    writeJsonAtomic(path.resolve(chapters), ready);
  } else {
    copyFileAtomic(path.resolve(chapters), chaptersFile);
  }
  // what each ref was told over, so a later commit that moves its lines is noticed (anchors.ts); written with a told
  // plan that passed the gate only, so a refusal or telling again with no chapters never takes a new baseline
  writeAnchors(dir, anchorsFor(ready, diff, readAnchors(dir), before));
  sweepOrphanShots(dir, ready.chapters || []);
  recordToldCommits(path.join(dir, 'meta.json'), refreshed);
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

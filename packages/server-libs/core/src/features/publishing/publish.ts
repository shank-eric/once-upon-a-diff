import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { StoredPr } from '@once-upon-a-diff/adapters/host-types';
import { readStoredPr } from '@once-upon-a-diff/foundation/gh';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds, type Build } from '@once-upon-a-diff/state/queues/requests/builds';
import {
  copyFileAtomic,
  readJson,
  writeJsonAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { parseUnifiedDiff } from '@once-upon-a-diff/stories/diff';
import { stateKeyOf } from '@once-upon-a-diff/stories/meta';
import { afterRebuild } from './after-rebuild.ts';
import { vetRebuild } from '@once-upon-a-diff/stories/rebuild';
import { storyIdForPr } from '@once-upon-a-diff/terms/ids';
import { indexStory, storyDirFor } from '@once-upon-a-diff/stories/placement';
import { noteSkeleton } from '@once-upon-a-diff/stories/skeleton';
import { readyPlan } from '@once-upon-a-diff/stories/validate';
import { expandHunksForPublish } from '@once-upon-a-diff/stories/hunk-ids';
import type { Plan } from '@once-upon-a-diff/stories/chapters';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

/** A rebuild that's being published: its request, the chapters before and after, and the drafts carried over. */
export type Rebuilt = {
  build: Build;
  before: Plan;
  after: Plan;
  counts: { carried: number; unmapped: number };
};

export function pendingRebuild(builds: Builds, id: string, meta: StoryMeta): Build | null {
  const build = builds.rebuildOf(id, meta);
  return build && build.status === 'pending' ? build : null;
}

type NumberedPr = StoredPr & { number: number };

function storedPrOf(source: string): NumberedPr {
  const pr = readStoredPr(source);
  if (!pr || !pr.repo || !pr.number) {
    throw new Error(`${source} doesn't say which PR it is (no pr.json naming it)`);
  }
  return pr as NumberedPr;
}

function vetRebuildRequest(
  home: string,
  rebuild: Build,
  { source, id, allowUncovered }: { source: string; id: string; allowUncovered: boolean },
): Rebuilt {
  // a rebuild the panel asked for: what was published before, checked against and carried into the new chapters
  const served = new StoryStore({ home }).dirOf(id);
  const before = (served && readJson<Plan>(path.join(served, 'chapters.json'), null)) || {};
  const after = readJson<Plan>(path.join(source, 'chapters.json'), null);
  if (!after || !existsSync(path.join(source, 'pr.diff'))) {
    throw new Error(`${source} needs chapters.json and pr.diff to publish a rebuild`);
  }
  const diff = parseUnifiedDiff(readFileSync(path.join(source, 'pr.diff'), 'utf8'));
  const { changed: expanded } = expandHunksForPublish(after, diff); // a chapter's `hunks` ids become refs before the rebuild is vetted
  const counts = vetRebuild(rebuild, before, after, { diff, allowUncovered });
  if (counts.carried || counts.unmapped || expanded) {
    writeJsonAtomic(path.join(source, 'chapters.json'), after); // so the next build keeps them
  }
  return { build: rebuild, before, after, counts };
}

// every chapter has a key and its refs, and the story's text links by them: refused here, not drawn wrong later
function keyChapters(source: string, dest: string): void {
  const plan = readJson<Plan>(path.join(source, 'chapters.json'), null);
  if (!plan) {
    return;
  }
  const diffFile = path.join(source, 'pr.diff');
  const diff = existsSync(diffFile) ? parseUnifiedDiff(readFileSync(diffFile, 'utf8')) : undefined;
  const expanded = diff ? expandHunksForPublish(plan, diff).changed : false;
  const assigned = readyPlan(plan, {
    diff,
    served: readJson<Plan>(path.join(dest, 'chapters.json'), null),
  });
  if (assigned.length || expanded) {
    writeJsonAtomic(path.join(source, 'chapters.json'), plan); // so the author's next edit keeps the keys
  }
}

function copyBuiltFiles(source: string, dest: string): void {
  for (const name of ['chapters.json', 'file-map.json']) {
    if (existsSync(path.join(source, name))) {
      copyFileAtomic(path.join(source, name), path.join(dest, name));
    }
  }
}

function writePublishedMeta(
  dest: string,
  pr: NumberedPr,
  source: string,
  kept: StoryMeta['card'],
): void {
  writeJsonAtomic(path.join(dest, 'meta.json'), {
    kind: 'github',
    repo: pr.repo,
    number: pr.number,
    url: pr.url,
    pr_title: pr.title || null,
    pr_author: pr.author || null, // whose PR it is: Fix before push is on only for the viewer's own
    head_oid: pr.headOid || null, // the commit the story was told from
    base_oid: pr.baseOid || null,
    head_ref: pr.headBranch || null, // the PR's branch, where a fix request's change goes
    source,
    published_at: new Date().toISOString(),
    ...(kept && { card: kept }), // meta.json is written whole: a published story keeps the card it recorded
  });
}

// the story is here, so a Build story or Update request for the PR is done, and a rebuild with it published again
function settleBuilds(
  builds: Builds,
  pr: NumberedPr,
  settled: { id: string; note: string | null; onNote?: (note: string) => void },
): void {
  try {
    builds.settle(pr.repo, pr.number, {
      story: settled.id,
      head: pr.headOid || null,
      published: true,
      note: settled.note,
    });
  } finally {
    if (settled.note) {
      settled.onNote?.(settled.note);
    }
  }
}

/**
 * Publishes a once-upon folder (what skills/once-upon's story.mjs built: pr.json, chapters.json, file-map.json, pr.diff) where
 * the bridge finds it, and settles the build request for the PR. Resolves to the story's id and folder, and the note a
 * rebuild leaves (null when this was not one). Throws with a message the CLI prints. `onNote` hears a rebuild's note once
 * the build request is settled, or when settling throws, so the note is not lost to a failure there.
 */
export function publishPrStory(
  home: string,
  {
    dir,
    id: wantedId,
    allowUncovered,
    onNote,
  }: { dir: string; id?: string; allowUncovered: boolean; onNote?: (note: string) => void },
): { id: string; dest: string; note: string | null } {
  const source = path.resolve(dir);
  const prJson = storedPrOf(source);
  const { repo } = prJson;
  const id = wantedId || storyIdForPr(repo, prJson.number);
  const builds = new Builds(home);
  const meta: StoryMeta = { kind: 'github', repo, number: prJson.number };
  const rebuild = pendingRebuild(builds, id, meta);
  const rebuilt = rebuild ? vetRebuildRequest(home, rebuild, { source, id, allowUncovered }) : null;
  // into the repo's checkout (.once-upon/<id>, kept out of git) when the bridge knows it, else ~/.once-upon/<id>
  const dest = storyDirFor(home, id, { repo, kind: 'github' });
  const servedFrom = new StoryStore({ home }).dirOf(id) ?? dest;
  const kept = readJson<StoryMeta>(path.join(servedFrom, 'meta.json'), null)?.card;
  keyChapters(source, dest);
  copyBuiltFiles(source, dest);
  noteSkeleton(dest, readJson<Plan>(path.join(source, 'chapters.json'), {}) || {});
  writePublishedMeta(dest, prJson, source, kept);
  indexStory(home, id, dest);
  const note = rebuilt
    ? afterRebuild(home, { id, stateKey: stateKeyOf(id, meta), ...rebuilt })
    : null;
  settleBuilds(builds, prJson, { id, note, onNote });
  return { id, dest, note };
}

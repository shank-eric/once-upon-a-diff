/*
 * Local stories move into the once-upon home (`doctor --fix`; plain `doctor` is the dry run and lists what it would do).
 * A story told in a worktree sat in <worktree>/.once-upon/<id>/ and died with it; the kept copy under kept-stories/ pointed
 * at a dead worktree. A story is moved (an in-checkout folder to <home>/<id>) or filled (a kept folder stays where it is)
 * only when everything it needs is recorded:
 *   - its branch, in its own meta.json (told with it);
 *   - its repo: meta.repo, else the `attached.repo` of the one card (stored, done or archived) whose `story` is the story's
 *     id and whose `attached.branch` is the story's branch. No such card, or more than one: listed, nothing attached;
 *   - its main checkout: meta.checkout, else the main checkout git itself reports for its worktree while that is there, else
 *     the one checkouts.json records for the repo when that folder is a main checkout (git's common dir is its own .git).
 * Everything else is listed with the field it lacks, for the user. No folder is searched for, no name or path is matched.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { moveDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { indexStory, inCheckout, mainCheckout } from '@once-upon-a-diff/stories/placement';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { repoKey } from '@once-upon-a-diff/terms/ids';

export interface StoryHomeResult {
  /** moved into <home>/<id>, or (a kept folder) given its repo and checkout where it is */
  done: { id: string; action: 'moved' | 'filled'; repo: string; checkout: string }[];
  /** left alone, with what is not recorded */
  listed: { id: string; dir: string; why: string }[];
}

/** The one card (any state, archived too) that records this story and branch: its repo, or why there is none. */
function repoFromCard(
  cards: BacklogItem[],
  id: string,
  branch: string,
): { repo: string } | { why: string } {
  const named = cards.filter((card) => card.story === id && card.attached?.branch === branch);
  if (named.length === 0) {
    return { why: 'no card records this story and branch' };
  }
  if (named.length > 1) {
    return { why: 'more than one card records this story and branch' };
  }
  const repo = named[0].attached?.repo ?? named[0].repo;
  return repo
    ? { repo }
    : { why: 'the one card that records this story and branch records no repo' };
}

/** A folder that is a repo's main checkout: git's common dir for it is its own .git. */
const isMainCheckout = (dir: string): boolean =>
  existsSync(dir) && mainCheckout(dir) === dir && existsSync(path.join(dir, '.git'));

function checkoutOf(home: string, meta: StoryMeta, repo: string): string | null {
  if (typeof meta.checkout === 'string' && existsSync(meta.checkout)) {
    return meta.checkout;
  }
  if (meta.repo_path && existsSync(meta.repo_path)) {
    const main = mainCheckout(meta.repo_path);
    if (isMainCheckout(main)) {
      return main;
    }
  }
  const seen = readJson<Record<string, string>>(path.join(home, 'checkouts.json'), {}) ?? {};
  const recorded = seen[repoKey(repo)];
  return recorded && isMainCheckout(recorded) ? recorded : null;
}

/** The local stories in a checkout's folder or under kept-stories/, never a disk scan: the index and the two home folders. */
function candidates(home: string): { id: string; dir: string; kept: boolean }[] {
  const keptRoot = path.join(home, 'kept-stories');
  return new StoryStore({ home })
    .dirs()
    .map(({ id, dir }) => ({ id, dir, kept: path.dirname(dir) === keptRoot }))
    .filter(({ dir, kept }) => kept || inCheckout(dir, home));
}

/** A kept story that already records its repo and checkout: a second run leaves it alone. */
const isFilledKept = (kept: boolean, meta: StoryMeta): boolean =>
  kept && !!meta.repo && !!meta.checkout;

/** What a candidate needs to be moved or filled, or why it is listed: its meta, repo and main checkout, all recorded. */
function planFor(
  home: string,
  cards: BacklogItem[],
  { id, dir, kept }: { id: string; dir: string; kept: boolean },
): { meta: StoryMeta; repo: string; checkout: string } | { why: string } | null {
  const meta = readMeta(dir) as StoryMeta;
  if (meta.kind !== 'local' || isFilledKept(kept, meta)) {
    return null; // not a local story, or a kept one already filled
  }
  if (!meta.branch) {
    return { why: 'meta.json records no branch' };
  }
  const found = meta.repo ? { repo: meta.repo } : repoFromCard(cards, id, meta.branch);
  if ('why' in found) {
    return found;
  }
  const checkout = checkoutOf(home, meta, found.repo);
  if (!checkout) {
    return { why: `no main checkout is recorded for ${found.repo}` };
  }
  const taken = path.join(home, id);
  return !kept && existsSync(taken)
    ? { why: `${taken} is taken` }
    : { meta, repo: found.repo, checkout };
}

/** Moves a story folder into the home (or leaves a kept one) and records its repo and checkout; the folder, or null. */
function writeHome(
  home: string,
  one: { id: string; dir: string; kept: boolean },
  plan: { meta: StoryMeta; repo: string; checkout: string },
): string | null {
  const target = one.kept ? one.dir : path.join(home, one.id);
  if (!one.kept && !moveDir(one.dir, target)) {
    return null;
  }
  const file = path.join(target, 'meta.json');
  const { repo, checkout } = plan;
  writeJsonAtomic(file, { ...readJson<StoryMeta>(file, plan.meta), repo, checkout });
  if (!one.kept) {
    indexStory(home, one.id, target);
  }
  return target;
}

/** Moves or fills each candidate that records enough (only with `write`), and lists the rest. */
export function storiesToHome(
  home: string,
  { write = false }: { write?: boolean } = {},
): StoryHomeResult {
  const cards = [...new BacklogStore(home).items(), ...archivedCards(home)];
  const result: StoryHomeResult = { done: [], listed: [] };
  for (const one of candidates(home)) {
    const { id, dir, kept } = one;
    const plan = planFor(home, cards, one);
    if (!plan) {
      continue;
    }
    if ('why' in plan) {
      result.listed.push({ id, dir, why: plan.why });
    } else if (!write || writeHome(home, one, plan)) {
      const { repo, checkout } = plan;
      result.done.push({ id, action: kept ? 'filled' : 'moved', repo, checkout });
    } else {
      result.listed.push({ id, dir, why: 'the folder could not be moved' });
    }
  }
  return result;
}

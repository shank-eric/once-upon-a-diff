/**
 * Which backlog cards a deploy landed: by the commit each card's agent recorded, never by a branch name. The agent
 * registry's finish events carry `result.commit` (and `result.card`); the card's tip is the newest such commit. A card has
 * landed when its tip is in the deployed range, as the commit itself (a fast-forward), as a picked sha (a batch deploy's
 * cherry-picks), or as the same change (stories/src/same-change.ts: a rebase, or a pick whose sha changed). A card whose recorded tip did not land is tried again
 * at its branch's tip as git has it at deploy (an amend after `handback --commit`). A card whose tip matched nothing stays open and
 * is reported, so a person closes it by id (`backlog done ID`). A card on hold lands like any other (a deploy closes it, and
 * `backlog reopen` is the way back), but is not reported while its tip is not in the range: it is paused.
 */
import { authorStamp, commitOf, commitsInRange, isAncestor } from '@once-upon-a-diff/adapters/git';
import { changeFingerprint, commitRange } from '@once-upon-a-diff/stories/same-change';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { runIsLive } from '../../../records/agents/events.ts';
import { type LedgerAgent } from '../../../records/agents/ledger.ts';
import type { BacklogItem } from '../types.ts';
import { isWorkRun, namedByRuns, runsOf } from '../phase/index.ts';
import { blockedShips } from '../ship-blocks.ts';
import type { ShipBlock } from '../ship-blocks.ts';
import { isClosed, isListed, isOnHold } from '../cards/state.ts';

export { recordedTips } from '../recorded-tips.ts';
export { blockedShips } from '../ship-blocks.ts';
export type { ShipBlock, ShipStep } from '../ship-blocks.ts';

/**
 * Whether a work run of the card is still going: an open run (a fix round included) that is not stale (no event for STALE_MS,
 * the rule the registry and the board use), so a crashed agent does not hold its card forever.
 */
function workInProgress(item: BacklogItem, agents: LedgerAgent[], nowMs: number): boolean {
  return runsOf(item, agents)
    .filter(isWorkRun)
    .some((run) => runIsLive(run, nowMs));
}

/** Why a card with work on it did not land. */
function whyOpen(recorded: string | undefined, tip: string | null, running: boolean): string {
  if (running) {
    return 'still in progress (its agent has a run going)';
  }
  if (!recorded) {
    return 'no recorded tip (no finished run named it with --commit and --card)';
  }
  return tip
    ? `tip ${recorded} is not in this deploy`
    : `tip ${recorded} is not a commit of this repo`;
}

export interface LandRange {
  from: string;
  to: string;
  /** a batch deploy's picked shas: a card whose tip is one of them landed, whatever its patch looks like now */
  picked?: string[];
}

/** What `landItems` found. `open` is the cards still open that an agent holds or work started on, with why. */
export interface LandResult {
  landed: { item: BacklogItem; sha: string }[];
  open: { item: BacklogItem; why: string }[];
}

/**
 * What a deploy range lands, as a lookup from a card's tip to the commit that went live (null when the tip is not in the range):
 * the tip itself (a fast-forward), the same change (a rebase, or a pick whose sha changed) or a picked sha (a batch deploy's
 * cherry-picks).
 */
function shaLandedBy(repo: string, range: LandRange): (tip: string) => string | null {
  const reachable = new Set(commitsInRange(repo, range.from, range.to));
  const changes = new Map<string, string>();
  for (const sha of commitsInRange(repo, range.from, range.to, { merges: false })) {
    const made = commitRange(repo, sha);
    const print = made && changeFingerprint(repo, made, { lockOnlyIsSame: false });
    if (print && !changes.has(print)) {
      changes.set(print, sha);
    }
  }
  const picked = new Set(
    (range.picked ?? []).flatMap((sha) => {
      const full = commitOf(repo, sha);
      return full ? [full] : [];
    }),
  );
  let stamps: Map<string, string> | null = null;
  const pickOf = (tip: string): string | null => {
    stamps ??= new Map(
      commitsInRange(repo, range.from, range.to, { merges: false }).flatMap((sha) => {
        const stamp = authorStamp(repo, sha);
        return stamp ? [[stamp, sha] as [string, string]] : [];
      }),
    );
    const stamp = authorStamp(repo, tip);
    return (stamp && stamps.get(stamp)) || null;
  };
  return (tip) => {
    if (reachable.has(tip)) {
      return tip;
    }
    const own = commitRange(repo, tip);
    const print = own && changeFingerprint(repo, own, { lockOnlyIsSame: false });
    if (print && changes.has(print)) {
      return changes.get(print) ?? null;
    }
    // the pick's context changed, so its patch differs: the commit that went live is the one that kept the tip's
    // author, date and message, else (nothing found) the tip as given
    return picked.has(tip) ? (pickOf(tip) ?? tip) : null;
  };
}

/** Whether a card is of this repo (a card with no repo, or a checkout with no name, counts). */
const ofThisRepo = (item: BacklogItem, repoName: string | null): boolean =>
  !item.repo || !repoName || sameRepo(item.repo, repoName);

/**
 * Whether a card that did not land is still work to report: a card a person listed (an agent's card that did not land is not
 * reported), of this repo (one with no repo counts), not on hold, and named by a run or started.
 */
function holdsWork(item: BacklogItem, repoName: string | null, agents: LedgerAgent[]): boolean {
  if (!isListed(item)) {
    return false;
  }
  return (
    ofThisRepo(item, repoName) &&
    !isOnHold(item) &&
    (namedByRuns(item, agents) || item.state === 'started')
  );
}

/** What `landItems` reads: the checkout and its name, the cards and their recorded tips, and the range the deploy landed. */
export interface LandItemsOptions {
  repo: string;
  repoName: string | null;
  items: BacklogItem[];
  tips: Map<string, string>;
  range: LandRange;
  agents?: LedgerAgent[];
  nowMs?: number;
}

/**
 * A card whose recorded tip is a commit of this repo and whose branch was amended since: what went live for the branch's tip
 * as git has it now (this repo's, local first). A branch that went back to an ancestor of the tip, or sits on another open
 * card's tip, is not an amend.
 */
function amendedLandedBy({
  repo,
  repoName,
  items,
  tips,
  landedSha,
}: Pick<LandItemsOptions, 'repo' | 'repoName' | 'items' | 'tips'> & {
  landedSha: (tip: string) => string | null;
}): (item: BacklogItem, tip: string) => string | null {
  const tipOwners = new Set(
    items.flatMap((item) => {
      const own = isClosed(item) ? null : commitOf(repo, tips.get(item.id) ?? '');
      return own ? [own] : [];
    }),
  );
  return (item, tip) => {
    if (!item.branch || !ofThisRepo(item, repoName)) {
      return null;
    }
    const now = commitOf(repo, item.branch) ?? commitOf(repo, `origin/${item.branch}`);
    if (!now || now === tip || tipOwners.has(now) || isAncestor(repo, now, tip)) {
      return null;
    }
    return landedSha(now);
  };
}

/**
 * The cards this deploy landed, in the checkout `repo` (every stored card, an agent's included: a finished commit in the range closes it). Pure of writes: the caller marks each landed card done. Only a
 * card of this repo is reported as open (a card with no repo counts); a card's tip that is not a commit of this repo is
 * skipped for landing.
 */
export function landItems({
  repo,
  repoName,
  items,
  tips,
  range,
  agents = [],
  nowMs = Date.now(),
}: LandItemsOptions): LandResult {
  const landedSha = shaLandedBy(repo, range);
  const amendedLanded = amendedLandedBy({ repo, repoName, items, tips, landedSha });
  const result: LandResult = { landed: [], open: [] };
  for (const item of items) {
    if (isClosed(item)) {
      continue;
    }
    const recorded = tips.get(item.id);
    const tip = recorded ? commitOf(repo, recorded) : null;
    const sha = tip ? (landedSha(tip) ?? amendedLanded(item, tip)) : null;
    if (sha) {
      result.landed.push({ item, sha });
    } else if (holdsWork(item, repoName, agents)) {
      result.open.push({
        item,
        why: whyOpen(recorded, tip, workInProgress(item, agents, nowMs)),
      });
    }
  }
  return result;
}

/**
 * The commits of a batch (in order) that cannot ship yet, matching each commit to its cards with `landItems` (the match `backlog land`
 * makes: the recorded tip as the commit, a picked sha, or the same change), taking each commit alone as a one-commit deploy (the range `sha^..sha`, so the same-change and author-stamp paths work).
 */
export function shipBlockedBy(
  options: Omit<LandItemsOptions, 'range'> & { shas: string[]; base: string },
): ShipBlock[] {
  const { shas, base, ...rest } = options;
  const steps = shas.map((sha) => ({
    sha,
    cards: landItems({ ...rest, range: { from: `${sha}^`, to: sha, picked: [sha] } }).landed.map(
      ({ item }) => item.id,
    ),
  }));
  return blockedShips(rest.items, steps);
}

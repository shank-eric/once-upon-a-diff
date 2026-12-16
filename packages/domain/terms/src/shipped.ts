/**
 * The pure rules of "this work shipped": one time rule, one window and the worktree scanner's merged / superseded flags read as one
 * answer. Cards, PRs and stories each say when they shipped in their own fields; they all agree on these.
 */

const HOUR_MS = 3600 * 1000;

/**
 * The ms of the first time that parses, else NaN. A merge with no `merged_at` is shipped when we noticed it (a landing's
 * `landed_at`, merged.json's `at`, the reflog), so list the merge time first and the noticed time after it.
 */
export function shippedAtMs(...times: (string | number | null | undefined)[]): number {
  for (const time of times) {
    const parsed = typeof time === 'string' ? Date.parse(time) : (time ?? NaN);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return NaN;
}

/** Whether work that shipped at `atMs` shipped longer than `hours` ago. A time that is NaN is not past: a caller that reads an unknown time as over says so. */
export const shippedPast = (atMs: number, nowMs: number, hours: number): boolean =>
  nowMs - atMs > hours * HOUR_MS;

/** Whether work that shipped at `atMs` shipped within `hours`. NaN is not within, so this is not `!shippedPast`. */
export const shippedWithin = (atMs: number, nowMs: number, hours: number): boolean =>
  nowMs - atMs <= hours * HOUR_MS;

/**
 * A worktree's `merged` and `superseded` flags as one answer. The scanner sets both or neither (null: not answered yet), so a
 * tree is `shipped` when either is true, `open` when both are false, and `unknown` otherwise: a caller picks its side of unknown.
 */
export function treeShipState(tree: {
  merged: boolean | null;
  superseded: boolean | null;
}): 'shipped' | 'open' | 'unknown' {
  if (tree.merged === true || tree.superseded === true) {
    return 'shipped';
  }
  return tree.merged === false && tree.superseded === false ? 'open' : 'unknown';
}

/** What the four places that know a piece of work shipped say; each is optional, structural so terms imports nothing. */
export type ShipSources = {
  pr?: { state: string; merged_at?: string | null } | null;
  tree?: { merged: boolean | null; superseded: boolean | null } | null;
  landedAt?: string | null;
  story?: { why?: string; at?: string; merged_at?: string | null } | null;
  noticedMs?: number;
};

function shipAtMs(sources: ShipSources): number {
  const { pr, landedAt, story } = sources;
  const times = [
    landedAt,
    pr?.state === 'merged' ? pr.merged_at : null,
    story?.why === 'merged' ? shippedAtMs(story.merged_at, story.at) : null,
  ]
    .map((time) => shippedAtMs(time))
    .filter((time) => !Number.isNaN(time));
  return times.length > 0 ? Math.min(...times) : shippedAtMs(sources.noticedMs);
}

const saysShipped = (sources: ShipSources, treeState: string): boolean =>
  !Number.isNaN(shippedAtMs(sources.landedAt)) ||
  sources.pr?.state === 'merged' ||
  sources.story?.why === 'merged' ||
  treeState === 'shipped';

/**
 * The one join: shipped when a card landed, a PR merged, a worktree's tree shipped or a story's merged.json says merged; open when
 * the tree says open or a PR is open and nothing says shipped; else unknown. A PR closed without a merge is not shipped.
 * `atMs` is the earliest time that parses (a merge time, a landing, merged.json's `at`, the noticed time), NaN when none does.
 */
export function shipOf(sources: ShipSources): {
  state: 'shipped' | 'open' | 'unknown';
  atMs: number;
} {
  const { pr, tree } = sources;
  const atMs = shipAtMs(sources);
  const treeState = tree ? treeShipState(tree) : 'unknown';
  if (saysShipped(sources, treeState)) {
    return { state: 'shipped', atMs };
  }
  const isOpen = treeState === 'open' || pr?.state === 'open';
  return { state: isOpen ? 'open' : 'unknown', atMs };
}

export const isShipped = (sources: ShipSources): boolean => shipOf(sources).state === 'shipped';

/*
 * A card's review round, beside cards/state.ts. Round 1 is the work up to its first push. After the push (a PR open, or the branch
 * simply on origin) new commits on the same branch are round 2 of the same card (round 3 when the branch went on after a push that
 * is already in the default branch: a branch reused after its PR merged): the card is back on the Mac's side, and the critic, the story and the
 * review of that round cover `origin/<branch>..HEAD` only, never what was already pushed. The round's base is derived, never
 * stored: while the branch is ahead it is the local `origin/<branch>` ref (a push ends the round, and the next one starts at the
 * new tip). It is handed out as a sha, because a story told over the ref name would re-resolve it on every refresh.
 */
import { ago } from '@once-upon-a-diff/terms/time';
import { shortSha } from '@once-upon-a-diff/terms/text';
import {
  commitOf,
  commitTime,
  defaultBranchRefOf,
  isAncestor,
} from '@once-upon-a-diff/adapters/git';
import { isWorkRun } from './phase/index.ts';
import type { BacklogItem } from './types.ts';
import type { LedgerAgent } from '../../records/agents/ledger.ts';

/** The base of a round after the first: the pushed tip the new commits are on top of. */
export interface RoundBase {
  /** which round the new commits are: 2, or 3 when the pushed tip they sit on is already in the default branch (a reused branch) */
  number: 2 | 3;
  /** the sha of the local `origin/<branch>` ref */
  sha: string;
  branch: string;
  /** when that commit was made, for the editor to catch a stale ref (a push from another clone) at a glance */
  at: Date | null;
}

const SHA_RE = /^[0-9a-f]{7,40}$/;

/** A finished work run whose recorded commit is on origin: the card's earlier round was pushed. */
function pushedARound(runs: LedgerAgent[], repo: string, origin: string): boolean {
  return runs.some(
    (run) =>
      isWorkRun(run) &&
      run.state === 'done' &&
      SHA_RE.test(run.result?.commit ?? '') &&
      isAncestor(repo, run.result?.commit ?? '', origin),
  );
}

/**
 * Whether the card is in a later round (not its first): its earlier work shipped (`pr`: a PR is the evidence, whatever else it
 * has) and its branch has commits the push did not carry (`ahead`). `pushed` is the other evidence of a shipped round, for a card
 * with no PR (a finished work run whose commit is on origin). The board asks this with its own measure of `ahead` (a batched
 * look at origin, which a card's story and PR are placed by); `roundBaseOf` asks it with the local `origin/<branch>` ref.
 */
export const isLaterRound = (
  card: { pr?: unknown },
  ahead: boolean | null | undefined,
  pushed = false,
): boolean => !!ahead && (!!card.pr || pushed);

/** Whether the pushed tip is already in the default branch: the branch is being reused after what it carried merged. */
function isMergedTip(checkout: string, origin: string): boolean {
  const main = defaultBranchRefOf(checkout);
  return !!main && isAncestor(checkout, origin, main.ref);
}

/**
 * The base of the card's round 2 (or later), or null when the card is in its first round or git cannot say. A round after the
 * first is when `origin/<branch>` is behind the branch (an ancestor of it, and not its tip: an amend or a rebase after the push
 * is no round, and reads null), and the card's earlier work was pushed (`isLaterRound`). `checkout` is any checkout of the repo:
 * refs/remotes are shared by every worktree. The number is 3 when the base is already in the default branch (the base stays
 * the same: merged commits are not reviewed again).
 */
export function roundBaseOf(
  item: Pick<BacklogItem, 'branch' | 'pr'>,
  runs: LedgerAgent[],
  checkout: string,
): RoundBase | null {
  const { branch } = item;
  if (!branch) {
    return null;
  }
  const origin = commitOf(checkout, `refs/remotes/origin/${branch}`);
  const tip = commitOf(checkout, `refs/heads/${branch}`);
  if (!origin || !tip || origin === tip || !isAncestor(checkout, origin, tip)) {
    return null;
  }
  if (!isLaterRound(item, true, !item.pr && pushedARound(runs, checkout, origin))) {
    return null;
  }
  const number = isMergedTip(checkout, origin) ? 3 : 2;
  return { number, sha: origin, branch, at: commitTime(checkout, origin) };
}

/**
 * The line that says a card is in a later round, for a dispatch or a start to print: the base, the commit's age (a stale ref,
 * from a push made in another clone, shows at a glance) and how to override it.
 */
export function roundNote(round: RoundBase, now = Date.now()): string {
  const age = round.at ? ` (${ago(round.at.toISOString(), now)})` : '';
  return `round ${round.number}: new commits on top of origin/${round.branch} = ${shortSha(round.sha)}${age}; the critic, the story and the review cover ${shortSha(round.sha)}..HEAD only (a story's --base is the sha; dispatch --base overrides)`;
}

/* The base is derived, never stored, and handed out as a sha: a story told over the ref name would re-resolve it on every refresh. */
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

/** An amend or rebase after the push is no round (null); the number is 3 when the base is already in the default branch. */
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

export function roundNote(round: RoundBase, now = Date.now()): string {
  const age = round.at ? ` (${ago(round.at.toISOString(), now)})` : '';
  return `round ${round.number}: new commits on top of origin/${round.branch} = ${shortSha(round.sha)}${age}; the critic, the story and the review cover ${shortSha(round.sha)}..HEAD only (a story's --base is the sha; dispatch --base overrides)`;
}

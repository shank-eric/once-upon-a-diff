import { lastActivity, type LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { KEEP_MS as FINISH_KEPT_MS } from '@once-upon-a-diff/adapters/stores/finished-agents';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { findTree, type WorktreeFacts } from './worktrees/worktrees.ts';
import type { BranchPr } from '@once-upon-a-diff/core/features/review/github-checks';
import { readyColumn, readyFactsOf } from '@once-upon-a-diff/state/queues/backlog/ready';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { treeShipState } from '@once-upon-a-diff/terms/shipped';
import { movedTip } from './stages/moved.ts';
import type { Lookups } from './stages/types.ts';

/**
 * A finished author's commit that waits on you: whether its branch is on origin yet and whether it has a PR (the `why` says
 * which; `pr` is `open` or GitHub's `none`, never unknown), and the branch and the worktree it is in (the card's Review and
 * Build story). Its column is `pendingColumn`.
 */
export interface PendingReview {
  pushed: boolean;
  pr: 'open' | 'none';
  branch: string;
  path: string;
  /** the branch has moved past the commit (a new commit or an amend), and no other run's card carries the tip */
  working: boolean;
  /** with `working`: the worktree's tip, which the card's Record as fix records */
  tip: string;
  /** with `working`: none of the card's own runs accounts for the tip (the board sets it): the card says "changed outside a run" */
  outside?: true;
}

/**
 * The column of a pending commit (ready.ts): an open PR is PR open, pushed with no PR is Ready to ship, else Ready for your
 * review, or Working when its branch has moved past the commit.
 */
export function pendingColumn(pending: PendingReview): 'pr_open' | 'ship' | 'ready' | 'working' {
  return readyColumn({ pr: pending.pr, pushed: pending.pushed, working: pending.working });
}

/** What pendingReview asks of the board to tell a branch that moved past the author's commit from one that did not. */
export interface MovedLookup extends Pick<Lookups, 'tipOf' | 'movedPast'> {
  /** whether another run's own commit is that tip, so its card carries it (this one is then not the card to go Working) */
  carried: (repo: string, branch: string, tip: string) => boolean;
}

/** What `pendingReview` reads: the agent, the scanner's worktrees and the lookups it may ask. */
export interface PendingReviewOptions {
  agent: Pick<LedgerAgent, 'state' | 'ended' | 'started'> &
    Partial<Pick<LedgerAgent, 'kind' | 'result' | 'repo' | 'branch' | 'lastEvent'>>;
  trees: WorktreeFacts[];
  branchPr: (repo: string, branch: string) => BranchPr | null | undefined;
  nowMs: number;
  prInfo?: (repo: string, number: number) => PrInfo | null;
  moved?: MovedLookup;
}

type PendingAgent = PendingReviewOptions['agent'];

const isDoneAuthor = (agent: PendingAgent): boolean =>
  agent.state === 'done' && agent.kind === 'author';

/** No activity on record, or the last was a week ago or more. */
function lapsed(agent: PendingAgent, nowMs: number): boolean {
  const since = lastActivity(agent);
  return !since || nowMs - since.getTime() >= FINISH_KEPT_MS;
}

const branchOf = (agent: PendingAgent): string | null =>
  agent.result?.branch ?? agent.branch ?? null;

const commitOf = (agent: PendingAgent): string => agent.result?.commit?.toLowerCase() ?? '';

function finishedCommit(agent: PendingAgent, nowMs: number) {
  const repo = agent.repo ?? null;
  const branch = branchOf(agent);
  const commit = commitOf(agent);
  if (!isDoneAuthor(agent) || commit.length < 7 || lapsed(agent, nowMs)) {
    return null;
  }
  return !repo || !isFeatureBranch(branch) ? null : { repo, branch, commit };
}

function openTree(trees: WorktreeFacts[], repo: string, branch: string) {
  const tree = findTree(trees, repo, branch);
  const tip = tree?.head?.toLowerCase() ?? '';
  if (!tree || !tip || tree.defaultBranch === branch || treeShipState(tree) !== 'open') {
    return null;
  }
  return { tree, tip };
}

function tipState(
  open: { tree: WorktreeFacts; tip: string },
  found: { repo: string; branch: string; commit: string },
  moved: MovedLookup | undefined,
): { tip: string; working: boolean } | null {
  if (open.tip.startsWith(found.commit)) {
    return { tip: open.tip, working: false };
  }
  if (!moved) {
    return null;
  }
  const looks = {
    tipOf: moved.tipOf,
    movedPast: (...args: Parameters<Lookups['movedPast']>) =>
      moved.carried(found.repo, found.branch, args[2]) ? null : moved.movedPast(...args),
  };
  const looked = movedTip(looks, open.tree, found.commit);
  if (!looked) {
    return null;
  }
  if (looked.tip.startsWith(found.commit)) {
    return { tip: looked.tip, working: false };
  }
  return looked.past ? { tip: looked.tip, working: true } : null;
}

function readyStateOf(
  options: PendingReviewOptions,
  found: { repo: string; branch: string },
  tree: WorktreeFacts,
) {
  const typed = options.agent.result?.pr;
  const prInfo = options.prInfo ?? (() => null);
  return readyFactsOf({
    branchPr: options.branchPr(found.repo, found.branch),
    typedPr: typed ? prInfo(found.repo, typed) : null,
    unpushed: tree.unpushed,
  });
}

/**
 * Whether a finished author's commit waits on you: it is done (not stopped or failed), an author's, with a
 * commit, on a registered repo and a branch that is not a default branch, whose worktree's tip is that commit and which
 * the scanner says is neither merged nor superseded (`trees`), and GitHub has answered for the branch: it has no PR
 * (`branchPr` null) or an open one (`branchPr`, or the PR number the agent typed at finish once `prInfo` has it open: a number
 * GitHub has not answered for is ignored, and a closed or merged PR is no open PR). Only what is already known counts: no
 * worktree facts, a merge state or PR not known yet, is no (the agent keeps today's column). A commit made in a main checkout with no linked worktree is never seen here, as the scanner lists linked
 * worktrees only. The tip must be the commit, so a later worktree on a reused branch name, or a later commit on the same
 * branch, is not this agent's to wait on. It waits at most a week after its last activity, the time a Finish is kept for
 * (finished-agents.ts), so a Finish on its card is never forgotten while the card could come back.
 *
 * With `moved`, a branch whose tip is a later commit (or an amend) of the author's, and not another run's finished work, keeps
 * the card, as `working`: someone is still changing it. Without it, or while the lookup has no answer, a moved branch is not
 * this agent's to wait on, as before.
 */
export function pendingReview(options: PendingReviewOptions): PendingReview | null {
  const { trees, moved, nowMs } = options;
  const found = finishedCommit(options.agent, nowMs);
  const open = found && openTree(trees, found.repo, found.branch);
  if (!found || !open) {
    return null;
  }
  const { branch } = found;
  const { tree } = open;
  const state = tipState(open, found, moved);
  if (!state) {
    return null;
  }
  const facts = readyStateOf(options, found, tree);
  return facts.pr === 'unknown'
    ? null
    : { pushed: facts.pushed === true, pr: facts.pr, branch, path: tree.path, ...state };
}

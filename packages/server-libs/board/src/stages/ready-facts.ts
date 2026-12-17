import { findTree, type WorktreeFacts } from '../worktrees/worktrees.ts';
import {
  notLandedElsewhere,
  readyFactsOf,
  UNKNOWN_READY,
  type ReadyFacts,
} from '@once-upon-a-diff/state/queues/backlog/ready';
import type { PrWatcher } from './pr-watcher.ts';
import { movedTip } from './moved.ts';
import type { Lookups } from './types.ts';

export interface ReadyBranch {
  repo: string | null;
  branch: string | null;
  typedPr?: number | null;
  reviewed?: { commit: string | null | undefined } & Pick<Lookups, 'tipOf' | 'movedPast'>;
}

const lowerOf = (text: string | null | undefined): string | undefined => text?.toLowerCase();

function withMovedPast(
  facts: ReadyFacts,
  tree: WorktreeFacts | undefined,
  reviewed: ReadyBranch['reviewed'],
): ReadyFacts {
  const commit = lowerOf(reviewed?.commit);
  if (!reviewed || !tree || !commit || facts.pr === 'open') {
    return facts;
  }
  const found = movedTip(reviewed, tree, commit);
  return found?.past
    ? { ...facts, working: true, moved: { tip: found.tip, path: tree.path } }
    : facts;
}

export function readyFactsFor(
  review: PrWatcher,
  branch: ReadyBranch,
  trees: WorktreeFacts[],
  nowMs: number,
): ReadyFacts {
  const { repo, branch: name, typedPr } = branch;
  if (!repo || !name) {
    return UNKNOWN_READY;
  }
  const tree = findTree(trees, repo, name);
  if (typedPr) {
    review.kickInfo(repo, typedPr, nowMs);
  }
  const facts = readyFactsOf({
    branchPr: review.branchPr(repo, name),
    typedPr: typedPr ? notLandedElsewhere(review.info(repo, typedPr), name) : null,
    unpushed: tree?.unpushed,
  });
  return withMovedPast(facts, tree, branch.reviewed);
}

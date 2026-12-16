/** What git says an author made: its worktree's HEAD and branch against the commit typed on the finish. */
import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import {
  commitOf,
  defaultBranchOf,
  isAncestor,
  worktreeFacts,
} from '@once-upon-a-diff/adapters/git';
import type { AgentResult } from '../agent-types.ts';
import type { LedgerAgent } from '../ledger.ts';
import { cardFacts } from './start-card.ts';
import type { RegistryCore } from './types.ts';

/**
 * Git is the truth for what an author made (ADR-29): its worktree's HEAD and branch, when the card's worktree (else the run's
 * checkout) is a checkout on a branch. A typed commit that is HEAD or behind it stands; one that is not is replaced, with a
 * warning. Anything git cannot say (no checkout, gone, detached, slow) goes on with what was typed, as before.
 */
export function checkAgainstGit(
  registry: RegistryCore,
  agent: LedgerAgent,
  result: AgentResult,
  warn?: (text: string) => void,
): void {
  const git = gitFactsOf(registry, agent);
  if (!git) {
    return;
  }
  const { dir, facts } = git;
  const typed = result.commit;
  const typedBehind = !!typed && !isAncestor(dir, typed, facts.head);
  if (typedBehind) {
    warn?.(
      `once-upon: --commit ${typed} is not in ${dir}'s history (HEAD ${facts.head}): recorded ${facts.head}`,
    );
  }
  if (typed ? typedBehind : !headIsUntouched(dir, facts.head, agent)) {
    result.commit = facts.head;
  }
  if (result.commit && result.branch !== facts.branch) {
    result.branch = facts.branch;
  }
}

/** The checkout git is asked about (the card's worktree, else the run's cwd) and what it says, when it is on the run's own feature branch. */
function gitFactsOf(registry: RegistryCore, agent: LedgerAgent) {
  const dir = (agent.card && cardFacts(registry, agent.card)?.worktree) || agent.cwd;
  const facts = dir ? worktreeFacts(dir) : null;
  return dir && facts && isOnItsBranch(facts, agent) ? { dir, facts } : null;
}

function isOnItsBranch(facts: { branch?: string | null } | null, agent: LedgerAgent): boolean {
  return isFeatureBranch(facts?.branch) && (!agent.branch || facts.branch === agent.branch);
}

/** Nothing typed: HEAD counts as made when it moved past the run's start tip and is not the default branch's own tip (a branch with nothing over main: its HEAD is the commit it was cut from, which a null start tip must not mistake for work). */
function headIsUntouched(dir: string, head: string, agent: LedgerAgent): boolean {
  const baseTip =
    defaultBranchCandidates(defaultBranchOf(dir))
      .map((name) => commitOf(dir, `refs/heads/${name}`))
      .find(Boolean) ?? null;
  return head === agent.tip || head === baseTip;
}

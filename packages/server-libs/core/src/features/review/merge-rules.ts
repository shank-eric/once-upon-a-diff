/** What stands between a PR and its merge button, and how many approvals the base branch's rulesets require. */
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { branchKey } from '@once-upon-a-diff/terms/ids';
import { github } from '@once-upon-a-diff/foundation/gh';
import type { MergeState } from '@once-upon-a-diff/adapters/host-types';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { plural } from '@once-upon-a-diff/terms/text';

type Merge = NonNullable<PrInfo['merge']>;

function blockedSummary(input: {
  approvals: number;
  required: number | null;
  review: PrInfo['review'];
  checks: PrInfo['checks'];
  unresolved: number;
}): Merge {
  const { approvals, required, review, checks, unresolved } = input;
  const short = required === null ? 0 : required - approvals;
  let text = 'blocked';
  let tone: 'warn' | 'bad' = 'warn';
  if (short > 0) {
    text = `needs ${plural(short, 'more approval')}`;
  } else if (review === 'changes_requested') {
    text = 'changes requested';
    tone = 'bad';
  } else if (checks === 'failure') {
    text = 'checks failing';
    tone = 'bad';
  } else if (checks === 'pending') {
    text = 'checks running';
  } else if (unresolved > 0) {
    text = 'open threads to resolve';
  } else if (review === 'review_required' || approvals === 0) {
    text = 'needs approval';
  }
  return { ready: false, text, tone };
}

/**
 * What stands between a PR and its merge button, in one plain line. Whether a PR merges cleanly only says there are no
 * conflicts, so this reads the merge state (clean: the button works; blocked: required reviews or checks are
 * missing; behind, unstable, dirty, draft) and, for blocked, says which of approvals, changes requested, checks or open
 * threads is the reason. null while GitHub is still working it out (unknown).
 */
export function mergeSummary(input: {
  status: MergeState | null | undefined;
  approvals: number;
  required: number | null;
  review: PrInfo['review'];
  checks: PrInfo['checks'];
  unresolved: number;
}): PrInfo['merge'] {
  const { status, approvals, required, review, checks, unresolved } = input;
  switch (status) {
    case 'clean':
    case 'has_hooks':
      return { ready: true, text: 'ready to merge', tone: 'ok' };
    case 'unstable':
      return { ready: true, text: 'ready to merge (optional checks failing)', tone: 'ok' };
    case 'draft':
      return { ready: false, text: 'draft', tone: 'warn' };
    case 'dirty':
      return { ready: false, text: 'conflicts', tone: 'bad' };
    case 'behind':
      return { ready: false, text: 'behind base', tone: 'warn' };
    case 'blocked':
      return blockedSummary({ approvals, required, review, checks, unresolved });
    default:
      return null;
  }
}

/**
 * The base branch's required approving reviews as its rulesets say (github.requiredApprovals), kept 30 minutes.
 */
const rulesKept = new Map<string, { at: number; required: number | null }>();
const RULES_MS = GITHUB_WINDOWS.mergeRules;
export async function rulesRequired(repo: string, base: string): Promise<number | null> {
  const key = branchKey(repo, base);
  const kept = rulesKept.get(key);
  if (kept && Date.now() - kept.at < RULES_MS) {
    return kept.required;
  }
  let required: number | null = null;
  try {
    required = await github.requiredApprovals(repo, base);
  } catch {
    // not readable with this login, or no rulesets: protection rules are all there is
    required = null;
  }
  rulesKept.set(key, { at: Date.now(), required });
  return required;
}

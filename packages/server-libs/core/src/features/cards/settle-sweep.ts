/*
 * `once-upon card settle`: the sweep that closes the stored cards nothing else will (state/src/queues/backlog/settle.ts has the rules).
 * `planSettle` reads and asks (git, GitHub, the story folders) and writes nothing; settle-write.ts journals, closes and undoes. Nothing here
 * runs by itself.
 */
import { readGithubAnswers } from '@once-upon-a-diff/adapters/stores/github-answers';
import type { MergedCheck } from '@once-upon-a-diff/adapters/host-types';
import { remoteBranchNames } from '@once-upon-a-diff/adapters/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isClosed, isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import {
  SETTLE_COOL_OFF_MS,
  SETTLE_RULES,
  SETTLE_RULE_TEXT,
  settleFor,
  type SettleOutcome,
  type SettleRule,
} from '@once-upon-a-diff/state/queues/backlog/settle';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import {
  branchVerdict,
  type BranchVerdict,
  type CheckoutOf,
  type CheckoutsOf,
} from './branch-settled.ts';
import { listWorktrees, worktreeBlock, type WorktreeListing } from './settle-worktrees.ts';
import {
  askedPrEnds,
  branchFact,
  landedTwins,
  prEndOf,
  runsNaming,
  type OriginAnswer,
} from './settle-facts.ts';

export interface SettleDeps {
  agents: () => LedgerAgent[];
  /** the running sessions' full ids; null when the registry cannot be trusted (every session's cards stay) */
  liveSessions: () => Promise<string[] | null>;
  checkoutOf: CheckoutOf;
  /** every known checkout of a repo (a branch live in any is live); left out, the one `checkoutOf` names */
  checkoutsOf?: CheckoutsOf;
  /** `git worktree list` of a checkout; left out, git is asked */
  listWorktrees?: WorktreeListing;
  remoteNames: (
    checkout: string,
  ) => Promise<{ ok: true; names: Set<string> } | { ok: false; error: string }>;
  /** GitHub's own answer for a branch's PR; left out, only the cached answers are read */
  checkMerged?: MergedCheck;
  storyBlocks: (item: BacklogItem) => boolean;
  now?: () => number;
}

export interface SettleEntry {
  item: BacklogItem;
  outcome: SettleOutcome;
}

export interface SettlePlan {
  entries: SettleEntry[];
  /** repos whose origin could not be asked: their gone branches are offered, and a write of C3 refuses */
  unreachable: { checkout: string; error: string }[];
  rules: SettleRule[];
}

interface GitFacts {
  verdicts: Map<string, BranchVerdict>;
  origin: Map<string, OriginAnswer>;
  unreachable: SettlePlan['unreachable'];
}

export const checkoutsOf =
  (deps: Pick<SettleDeps, 'checkoutOf' | 'checkoutsOf'>): CheckoutsOf =>
  (repo) =>
    deps.checkoutsOf?.(repo) ?? (deps.checkoutOf(repo) ? [deps.checkoutOf(repo) as string] : []);

/** The worktree listing of each checkout, asked once. */
export function cachedListing(deps: Pick<SettleDeps, 'listWorktrees'>): WorktreeListing {
  const seen = new Map<string, ReturnType<WorktreeListing>>();
  const list = deps.listWorktrees ?? listWorktrees;
  return (checkout) => {
    if (!seen.has(checkout)) {
      seen.set(checkout, list(checkout));
    }
    return seen.get(checkout) ?? null;
  };
}

/** git's verdict on each feature branch, and origin's branch list for each checkout that has one gone from the local refs. */
async function askGit(open: BacklogItem[], deps: SettleDeps): Promise<GitFacts> {
  const facts: GitFacts = { verdicts: new Map(), origin: new Map(), unreachable: [] };
  for (const item of open.filter((one) => isFeatureBranch(one.branch))) {
    facts.verdicts.set(item.id, branchVerdict(item, checkoutsOf(deps)));
  }
  const gone = open.filter((one) => facts.verdicts.get(one.id) === 'gone');
  for (const checkout of new Set(gone.flatMap((one) => deps.checkoutOf(one.repo) ?? []))) {
    const listed = await deps.remoteNames(checkout);
    facts.origin.set(checkout, listed.ok ? { names: listed.names } : { failed: listed.error });
    if (!listed.ok) {
      facts.unreachable.push({ checkout, error: listed.error });
    }
  }
  return facts;
}

/** What the sweep would do under `rules` (all five by default): reads and asks, writes nothing. */
export async function planSettle(
  home: string,
  deps: SettleDeps,
  rules: readonly SettleRule[] = SETTLE_RULES,
): Promise<SettlePlan> {
  const now = deps.now?.() ?? Date.now();
  const items = new BacklogStore(home).items();
  const open = items.filter((item) => !isClosed(item) && !isListed(item));
  const runs = runsNaming(deps.agents());
  const live = await deps.liveSessions();
  const answers = readGithubAnswers(home, now);
  const asked = deps.checkMerged ? await askedPrEnds(open, answers, deps.checkMerged) : new Map();
  const listing = cachedListing(deps);
  const git = rules.includes('C3')
    ? await askGit(open, deps)
    : ({ verdicts: new Map(), origin: new Map(), unreachable: [] } as GitFacts);
  const twinOf = landedTwins(items);
  const entries = open.map((item) => ({
    item,
    outcome: settleFor(
      item,
      {
        nowMs: now,
        coolOffMs: SETTLE_COOL_OFF_MS,
        runs: runs.get(item.id) ?? [],
        liveSession: !!item.session && (live === null || live.includes(item.session)),
        pr: () => prEndOf(item, answers, asked),
        twin: () => twinOf(item),
        branch: () =>
          branchFact(
            git.verdicts.get(item.id) ?? 'none',
            item,
            git.origin.get(deps.checkoutOf(item.repo) ?? '') ?? {},
            answers,
          ),
        worktree: () => worktreeBlock(item, checkoutsOf(deps)(item.repo), listing),
        storyBlocks: () => deps.storyBlocks(item),
      },
      rules,
    ),
  }));
  return { entries, unreachable: git.unreachable, rules: [...rules] };
}

export type Closing = SettleEntry & { outcome: Extract<SettleOutcome, { kind: 'close' }> };
export const closings = (plan: SettlePlan): Closing[] =>
  plan.entries.filter((entry): entry is Closing => entry.outcome.kind === 'close');

/** The dry run's text: counts per rule, then a line per card (id, source, rule and reason; never a title or story text). */
export function settleLines(plan: SettlePlan, write: boolean): string[] {
  const closing = closings(plan);
  const offered = plan.entries.filter((entry) => entry.outcome.kind === 'offer');
  const kept = plan.entries.filter((entry) => entry.outcome.kind === 'keep');
  const counts = plan.rules.map(
    (rule) =>
      `${rule} ${SETTLE_RULE_TEXT[rule]}: ${closing.filter((one) => one.outcome.rule === rule).length}`,
  );
  const lines = (list: SettleEntry[], label: (entry: SettleEntry) => string) =>
    list.map(
      (entry) =>
        `${label(entry)}  ${entry.item.id}  ${entry.item.source}  ${(entry.outcome as { why: string }).why}`,
    );
  return [
    `${write ? 'closed' : 'would close'} ${closing.length} of ${plan.entries.length} automatic open cards`,
    ...counts.map((line) => `  ${line}`),
    `offered, no rule closes them: ${offered.length}; kept by a guard: ${kept.length}`,
    ...plan.unreachable.map((one) => `origin could not be asked for ${one.checkout}: ${one.error}`),
    ...lines(closing, (entry) => (entry.outcome as Closing['outcome']).rule),
    ...lines(offered, () => 'offer'),
  ];
}

export const originBranchNames = (checkout: string): ReturnType<typeof remoteBranchNames> =>
  remoteBranchNames(checkout, 30_000);

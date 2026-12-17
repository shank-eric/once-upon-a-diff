import { branchKey, repoKey } from '@once-upon-a-diff/terms/ids';
import { isShipped, shippedAtMs } from '@once-upon-a-diff/terms/shipped';
import { checkoutFor, sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { agentLinks, startedLinks } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import type { Worktree } from '@once-upon-a-diff/state/queues/backlog/backlog-links';
import { checkoutsOf } from '../worktrees/checkouts.ts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { BoardSession, BoardStartedLinks } from '@once-upon-a-diff/contracts/types';
import type { BuildContext, Work } from './types.ts';
import { dirOf } from './worktrees.ts';
import { branchOfWork } from './works.ts';

/** A time as the links carry it: ms, or null when it is not known. */
const atOrNull = (when: number): { at: number | null } => ({
  at: Number.isNaN(when) ? null : when,
});

/** What a started item is linked against. */
export interface BoardLinkFacts {
  items: BacklogItem[];
  live: LiveSession[];
  agents: LedgerAgent[];
  works: Map<string, Work>;
  /** the newest local story's checkout for each repo and branch */
  localCheckouts: Map<string, { story: string; checkout: string }>;
  repoBySession: Map<string, string | null>;
  sessionViews: Map<string, BoardSession>;
  /** the checkouts the board has seen (`BuildInputs.seenCheckouts`) */
  seenCheckouts: string[];
}

/** Every checkout of the repo the board can learn of (checkouts.ts); checkout_dirs only when none turns up. */
async function checkoutDirsOf(
  ctx: BuildContext,
  repo: string,
  { live, agents, localCheckouts, repoBySession, seenCheckouts }: BoardLinkFacts,
): Promise<Set<string>> {
  return new Set<string>(
    await checkoutsOf(repo, {
      sessionDirs: live
        .filter((session) => sameRepo(repoBySession.get(session.session), repo))
        .map((session) => session.cwd),
      agentTasks: agents
        .filter(
          (agent) =>
            runIsOpen(agent) ||
            (agent.ended?.getTime() ?? 0) >= ctx.nowMs - ctx.settings.doneHours * 3600 * 1000,
        )
        .map((agent) => agent.task),
      seenDirs: [...seenCheckouts, ...[...localCheckouts.values()].map((found) => found.checkout)],
      dirOf,
      repoOf: (dir) => ctx.facts.git.repoOf(dir),
      fallback: () => checkoutFor(ctx.home, repo),
    }),
  );
}

async function worktreesOfDirs(ctx: BuildContext, dirs: Set<string>): Promise<Worktree[]> {
  const seenPaths = new Set<string>();
  const list: Worktree[] = [];
  for (const dir of await Promise.all(
    [...dirs].map((one) => ctx.facts.git.worktreesOf(one, ctx.nowMs)),
  )) {
    for (const [index, tree] of dir.entries()) {
      if (!seenPaths.has(tree.path)) {
        seenPaths.add(tree.path);
        list.push(index === 0 ? { ...tree, main: true } : tree);
      }
    }
  }
  return list;
}

async function treesByRepoOf(
  ctx: BuildContext,
  wanted: BacklogItem[],
  facts: BoardLinkFacts,
): Promise<Map<string, Worktree[]>> {
  const treesByRepo = new Map<string, Worktree[]>();
  await Promise.all(
    [...new Set(wanted.flatMap((item) => (item.repo ? [repoKey(item.repo)] : [])))].map(
      async (key) => {
        const repo = wanted.find((item) => item.repo && repoKey(item.repo) === key)?.repo as string;
        treesByRepo.set(key, await worktreesOfDirs(ctx, await checkoutDirsOf(ctx, repo, facts)));
      },
    ),
  );
  return treesByRepo;
}

async function landedBranchesOf(
  ctx: BuildContext,
  worked: BacklogItem[],
  treesByRepo: Map<string, Worktree[]>,
): Promise<Map<string, { at: number | null }>> {
  const landedBranches = new Map<string, { at: number | null }>();
  await Promise.all(
    worked.map(async (item) => {
      const landed = await ctx.facts.git.mergedLocally(
        treesByRepo.get(repoKey(item.repo)) ?? [],
        item.branch as string,
        ctx.nowMs,
      );
      if (landed) {
        landedBranches.set(branchKey(item.repo, item.branch as string), landed);
      }
    }),
  );
  return landedBranches;
}

function mergedLookup(
  ctx: BuildContext,
  works: Map<string, Work>,
  found: {
    treesByRepo: Map<string, Worktree[]>;
    landedBranches: Map<string, { at: number | null }>;
  },
): (repo: string | null, branch: string) => { at: number | null } | null {
  const { nowMs } = ctx;
  const { treesByRepo, landedBranches } = found;
  const mergedWorks = [...works.values()].filter((work) => work.mergedAt);
  return (repo, branch) => {
    const landed = landedBranches.get(branchKey(repo, branch));
    if (landed) {
      return landed;
    }
    const mergedWork = mergedWorks.find(
      (work) =>
        work.repo &&
        repo &&
        sameRepo(work.repo, repo) &&
        branchOfWork(ctx.facts.review, work) === branch,
    );
    if (mergedWork) {
      return atOrNull(shippedAtMs(mergedWork.mergedAt));
    }
    const tree = treesByRepo.get(repoKey(repo))?.find((one) => one.branch === branch);
    if (repo && tree) {
      ctx.facts.review.kickBranch(repo, branch, tree.path, nowMs);
    }
    const pr = repo ? ctx.facts.review.branchPr(repo, branch) : null;
    if (!pr || !isShipped({ pr })) {
      return null;
    }
    return atOrNull(shippedAtMs(pr.merged_at));
  };
}

/**
 * What is working each started item, and each open item a run names: its worktrees (looked up per repo, every checkout the board can learn of), the
 * sessions in them, its agent, and whether its branch merged. Keyed by item id; an item nothing is found for has none.
 */
export async function readBacklogLinks(
  ctx: BuildContext,
  facts: BoardLinkFacts,
): Promise<Map<string, BoardStartedLinks>> {
  const { items: backlogItems, agents, works, repoBySession, sessionViews } = facts;
  const startedItems = backlogItems.filter((item) => item.state === 'started' && item.branch);
  const treesByRepo = await treesByRepoOf(ctx, startedItems, facts);
  const landedBranches = await landedBranchesOf(ctx, startedItems, treesByRepo);
  const linkFacts = {
    worktrees: treesByRepo,
    sessions: [...sessionViews.values()].map((view) => ({
      id: view.id,
      title: view.title,
      cwd: view.cwd,
      repo: repoBySession.get(view.id) ?? null,
      branch: view.branch,
    })),
    agents,
    merged: mergedLookup(ctx, works, { treesByRepo, landedBranches }),
  };
  const links = new Map<string, BoardStartedLinks>();
  for (const item of startedItems) {
    const found = startedLinks(item, linkFacts);
    if (found) {
      links.set(item.id, found);
    }
  }
  // an open item a run names is linked by the agent alone (a branch comes with a `start`)
  for (const item of backlogItems) {
    const found = item.state === 'open' ? agentLinks(item, linkFacts) : null;
    if (found) {
      links.set(item.id, found);
    }
  }
  return links;
}

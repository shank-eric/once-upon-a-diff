import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { prWorkKey } from '@once-upon-a-diff/terms/ids';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { Sorting } from './session-sorting.ts';
import type { BuildContext, Work } from './types.ts';
import { branchOfWork, startWork } from './works.ts';

/** Whether a work is still open: not merged, and (when GitHub has said) its PR open. */
export function isOpenWork(ctx: BuildContext, candidate: Work): boolean {
  return (
    !candidate.mergedAt &&
    (!candidate.number ||
      !candidate.repo ||
      (ctx.facts.review.info(candidate.repo, candidate.number)?.state ?? 'open') === 'open')
  );
}

interface BranchOfWork {
  repo: string;
  branch: string;
  kickable: boolean;
  card?: string;
}

const hasWork = (ctx: BuildContext, candidate: Work): boolean =>
  isOpenWork(ctx, candidate) && !!(candidate.number || candidate.story || candidate.local);

// GitHub is asked from the session's own folder, so only for a branch of the repo it is in
function kickBranch(ctx: BuildContext, session: LiveSession, where: BranchOfWork): void {
  if (where.kickable) {
    ctx.facts.review.kickBranch(where.repo, where.branch, session.cwd, ctx.nowMs);
  }
}

// the work on the card its runs name, by the card's id (a head renamed since the card was stored is still its work), else the
// work on that branch
function existingWork({ ctx, works }: Sorting, where: BranchOfWork): Work | undefined {
  const byCard = where.card
    ? [...works.values()].find((one) => one.card === where.card && hasWork(ctx, one))
    : undefined;
  return (
    byCard ??
    [...works.values()].find(
      (candidate) =>
        candidate.repo &&
        sameRepo(candidate.repo, where.repo) &&
        branchOfWork(ctx.facts.review, candidate) === where.branch &&
        hasWork(ctx, candidate),
    )
  );
}

function startPrWork(sort: Sorting, session: LiveSession, where: BranchOfWork): Work | undefined {
  const { ctx, works } = sort;
  const found = ctx.facts.review.branchPr(where.repo, where.branch);
  kickBranch(ctx, session, where);
  if (!found || found.state !== 'open') {
    return undefined;
  }
  const key = prWorkKey(where.repo, found.number);
  if (!works.has(key)) {
    startWork(works, {
      key,
      repo: where.repo,
      number: found.number,
      branch: where.branch,
      story: null,
      mergedAt: null,
      title: null,
      built: false,
    });
  }
  return works.get(key);
}

function takePrFromGithub(
  sort: Sorting,
  session: LiveSession,
  where: BranchOfWork,
  work: Work,
): void {
  const { ctx, works } = sort;
  const found = ctx.facts.review.branchPr(where.repo, where.branch);
  kickBranch(ctx, session, where);
  if (found && found.state === 'open' && !works.has(prWorkKey(where.repo, found.number))) {
    work.number = found.number;
  } else if (found && isShipped({ pr: found })) {
    // the branch's PR merged: its local story is done, so a session still on the branch is a card of its own
    work.number = found.number;
    work.mergedAt = found.merged_at;
  }
}

/**
 * The work a session on this branch joins: one that has the branch, else one a PR GitHub has open for the branch starts.
 * A work with a local story and no PR takes the PR number (or merge) GitHub reports, once it does.
 */
export function workForBranch(
  sort: Sorting,
  session: LiveSession,
  where: BranchOfWork,
): Work | undefined {
  const work = existingWork(sort, where) ?? startPrWork(sort, session, where);
  if (work && !work.number && work.local) {
    takePrFromGithub(sort, session, where, work);
  }
  return work;
}

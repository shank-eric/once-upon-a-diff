import { commitOf, isAncestor } from '@once-upon-a-diff/adapters/git';
import type { Approval, CarryVia } from './review-record.ts';
import { approvalFresh, isLapsed } from './story-state.ts';

type StoredApproval = Approval;

/** Whether an approval is one a rebase could carry: it names the base it was given over, has not lapsed and is still fresh. */
export function isRebaseCarriable(
  approval: StoredApproval | null,
  now: number,
): approval is StoredApproval & { base_oid: string } {
  return !!approval?.base_oid && !isLapsed(approval) && approvalFresh(approval, now);
}

/** Whether a rebase, deploy fix or conflict fix may carry the approval: fresh (a lapsed one may still be carried, unlike a rebase's). */
export const isCarriableByFixer = (
  approval: StoredApproval | null | undefined,
  now: number,
): approval is StoredApproval => !!approval && approvalFresh(approval, now);

/** The commit an approval was first given for, through any number of carries. */
export const carriedFrom = (approval: Pick<Approval, 'head_oid' | 'carried'>): string =>
  approval.carried?.from ?? approval.head_oid;

/** The `carried` note of an approval moved from `from` by a run (or a rebase with no run: ''), at `now`. */
export const carriedNote = (
  from: string,
  run: string,
  now: number,
  via?: CarryVia,
): NonNullable<Approval['carried']> => ({
  from,
  at: new Date(now).toISOString(),
  run,
  ...(via && { via }),
});

export function carriedApproval(
  approval: Approval,
  {
    tip,
    base,
    run,
    now,
    via,
  }: {
    tip: string;
    base: string | null;
    run: string;
    now: number;
    via?: CarryVia;
  },
): Approval {
  const { lapsed: _lapsed, lapse: _lapse, ...kept } = approval;
  return {
    ...kept,
    head_oid: tip,
    base_oid: base,
    carried: carriedNote(carriedFrom(approval), run, now, via),
  };
}

/** the push spent the approval, so a later fixer commit is a new round; a stale or missing ref reads as not pushed */
export function isApprovalPushed(repo: string, branch: string, approvedHead: string): boolean {
  const origin = commitOf(repo, `refs/remotes/origin/${branch}`);
  return !!origin && isAncestor(repo, approvedHead, origin);
}

/**
 * What the board shows about a PR (PrInfo), read from the PR check's first page: approvals, merge state, checks, and when
 * you and others last acted on it.
 */
import { mergeSummary } from './merge-rules.ts';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import type { Person, PullSnapshot } from '@once-upon-a-diff/adapters/host-types';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';

export const latest = (times: (string | undefined)[]): string | null =>
  times
    .filter((time): time is string => !!time)
    .sort()
    .pop() ?? null;

/** Accounts that are tools, not people: a `[bot]` login, the host's bot accounts, and the usual CI and scanner accounts. */
const BOT_LOGIN =
  /\[bot\]$|^(snyk-io|cypress|github-actions.*|dependabot.*|renovate.*|codecov.*|sonarcloud.*)$/i;
const isBotLike = (author: Person | null) => !author || author.bot || BOT_LOGIN.test(author.login);
/** The automated AI review posts under a person's account and leaves this marker in its comments. */
const AI_REVIEW_MARKER = 'claude-ai-review';

/**
 * When someone else last asked something of you on a PR, which the board compares with your own last activity.
 *
 * On your own PR anyone counts: a standing CHANGES_REQUESTED review, or an unresolved review thread whose latest
 * comment that counts is by someone else (bots don't count, and neither does an AI-review comment unless it opened the
 * thread). Issue comments and COMMENTED reviews don't count, because nothing is asked of you in them.
 *
 * On someone else's PR, where you are one reviewer among several, only an answer to you counts: the same kind of latest
 * comment, in an unresolved thread you started or commented in. A thread you aren't in is for the author and the others
 * in it, and so is another reviewer's CHANGES_REQUESTED. (A review GitHub asks of you again is the PR's
 * `review_requested`, which the board reads on its own.)
 */
function actionAt(pr: PullSnapshot, viewer: string): string | null {
  const own = pr.author?.login.toLowerCase() === viewer;
  const times = [
    ...(own ? changesRequestedTimes(pr, viewer) : []),
    ...pr.threads.map((thread) => threadAskedAt(thread, viewer, own)),
  ];
  return latest(times);
}

/** When each standing CHANGES_REQUESTED review by someone else (a person, not a bot) was submitted. */
function changesRequestedTimes(pr: PullSnapshot, viewer: string): (string | undefined)[] {
  const standing = new Set(
    pr.standingReviews
      .filter((review) => review.verdict === 'changes_requested')
      .map((review) => review.author?.login.toLowerCase()),
  );
  return pr.reviews
    .filter((review) => {
      const login = review.author?.login.toLowerCase();
      const isOtherHuman = !!login && login !== viewer && !isBotLike(review.author);
      return review.verdict === 'changes_requested' && isOtherHuman && standing.has(login);
    })
    .map((review) => review.at);
}

/** When an unresolved thread last asked something of the viewer, undefined when it asks nothing (on someone else's PR, only a thread the viewer is in counts). */
function threadAskedAt(
  thread: PullSnapshot['threads'][number],
  viewer: string,
  own: boolean,
): string | undefined {
  if (thread.resolved) {
    return undefined;
  }
  const opener = thread.opener;
  const viewerIn = [...(opener ? [opener] : []), ...thread.comments].some(
    (comment) => comment.author?.login.toLowerCase() === viewer,
  );
  if (!own && !viewerIn) {
    return undefined;
  }
  // the newest comment that counts decides: bots and AI-review replies (unless one opened the thread) are passed
  // over, so they can't hide a person's request, and if that comment is yours nothing is asked
  const deciding = [...thread.comments]
    .reverse()
    .find(
      (comment) =>
        !isBotLike(comment.author) &&
        (!(comment.body || '').includes(AI_REVIEW_MARKER) || (opener && opener.at === comment.at)),
    );
  return deciding && deciding.author?.login.toLowerCase() !== viewer ? deciding.at : undefined;
}

const isViewer = (author: Person | null, viewer: string) => author?.login.toLowerCase() === viewer;

function viewerAt(pr: PullSnapshot, viewer: string): string | null {
  const stamped = [
    ...pr.reviews,
    ...pr.threads.flatMap((thread) => thread.comments),
    ...pr.comments,
  ];
  const commit = pr.lastCommit;
  return latest([
    ...stamped.filter((item) => isViewer(item.author, viewer)).map((item) => item.at),
    commit?.authorLogin?.toLowerCase() === viewer ? commit.at : undefined,
  ]);
}

function reviewOf(pr: PullSnapshot, approvals: number): PrInfo['review'] {
  if (pr.standingReviews.some((opinion) => opinion.verdict === 'changes_requested')) {
    return 'changes_requested';
  }
  if (pr.decision) {
    return pr.decision;
  }
  return approvals > 0 ? 'approved' : null;
}

function requiredOf(pr: PullSnapshot, rulesetRequired: number | null): number | null {
  const counts = [pr.requiredByProtection, rulesetRequired].filter(
    (count): count is number => typeof count === 'number',
  );
  return counts.length ? Math.max(...counts) : null;
}

/** What the board shows about a PR, from the query's first page. `required` is the strictest of protection and the rulesets, which GitHub enforces together. */
export function infoOf(
  pr: PullSnapshot,
  viewer: string,
  {
    repo,
    number,
    rulesetRequired,
  }: { repo: string; number: number; rulesetRequired: number | null },
): PrInfo {
  const checks = pr.lastCommit?.checks ?? null;
  const approvals = pr.standingReviews.filter((review) => review.verdict === 'approved').length;
  const review = reviewOf(pr, approvals);
  const required = requiredOf(pr, rulesetRequired);
  const unresolved = pr.threads.filter((thread) => !thread.resolved).length;
  const { state } = pr;
  return {
    number: pr.number ?? number,
    url: pr.url || prUrl(repo, number),
    title: pr.title || `${repo}#${number}`,
    state,
    draft: pr.draft,
    branch: pr.headBranch,
    author: pr.author?.login ?? null,
    mine: !!pr.author && isViewer(pr.author, viewer),
    review_requested: pr.requestedReviewers.some((login) => login.toLowerCase() === viewer),
    approvals,
    required,
    review,
    checks,
    merge:
      state === 'open'
        ? mergeSummary({
            status: pr.mergeState,
            approvals,
            required,
            review,
            checks,
            unresolved,
          })
        : null,
    merged_at: pr.mergedAt,
    unresolved,
    viewer_at: viewerAt(pr, viewer),
    others_at: actionAt(pr, viewer),
  };
}

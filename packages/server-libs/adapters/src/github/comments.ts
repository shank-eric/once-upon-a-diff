/** The reviewer's comments on a PR (REST). */
import type { CodeHost, GithubComment } from '../host-types.ts';
import type { Gh } from './run.ts';

/** What `gh api` gives back for a comment or a review: just what's read here. */
interface RawComment {
  id?: number;
  user?: { login?: string } | null;
  state?: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  body?: string;
  html_url?: string;
}
const reviewEntry = (
  state: GithubComment['state'],
  review: RawComment,
  url: string | null,
): GithubComment => ({ state, path: null, line: 0, body: review.body as string, url });

/** A pending review's line comments, then its own body when it has one. */
function pendingEntries(review: RawComment, comments: RawComment[]): GithubComment[] {
  const out: GithubComment[] = comments.map((comment) => ({
    state: 'pending',
    path: comment.path as string,
    line: comment.line || comment.original_line || 0,
    body: comment.body as string,
    url: review.html_url || null,
  }));
  if (review.body) {
    out.push(reviewEntry('pending', review, review.html_url || null));
  }
  return out;
}

export const commentsCalls = ({ api }: Gh): Pick<CodeHost, 'reviewerComments'> => {
  const list = (path: string) => api<RawComment[]>(path, { paginate: true });
  return {
    async reviewerComments(repo, number, login) {
      const base = `repos/${repo}/pulls/${number}`;
      const [reviewComments, reviews, issueComments] = await Promise.all([
        list(`${base}/comments?per_page=100`),
        list(`${base}/reviews?per_page=100`),
        list(`repos/${repo}/issues/${number}/comments?per_page=100`),
      ]);
      const mine = (item: RawComment) => item && item.user && item.user.login === login;
      const out: GithubComment[] = [];
      for (const comment of reviewComments.filter(mine)) {
        out.push({
          state: 'posted',
          path: comment.path as string,
          line: comment.line || comment.original_line || 0,
          body: comment.body as string,
          url: comment.html_url as string,
        });
      }
      for (const comment of issueComments.filter(mine)) {
        out.push({
          state: 'posted',
          path: null,
          line: 0,
          body: comment.body as string,
          url: comment.html_url as string,
        });
      }
      for (const review of reviews.filter(mine)) {
        if (review.state === 'PENDING') {
          const pending = await list(`${base}/reviews/${review.id}/comments?per_page=100`);
          out.push(...pendingEntries(review, pending));
        } else if (review.body) {
          out.push(reviewEntry('posted', review, review.html_url as string));
        }
      }
      return out;
    },
  };
};

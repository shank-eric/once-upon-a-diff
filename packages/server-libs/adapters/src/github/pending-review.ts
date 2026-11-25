/** The reviewer's pending review on a PR, and a comment added to it. */
import type { CodeHost } from '../host-types.ts';
import type { Gh } from './run.ts';

const FIND = `query($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      reviews(states: PENDING, first: 20) { nodes { id author { login } } }
    }
  }
}`;
const START = `mutation($pr: ID!) {
  addPullRequestReview(input: { pullRequestId: $pr }) { pullRequestReview { id state } }
}`;
const THREAD = `mutation($review: ID!, $path: String!, $line: Int!, $side: DiffSide!, $body: String!) {
  addPullRequestReviewThread(input: { pullRequestReviewId: $review, path: $path, line: $line, side: $side, body: $body }) {
    thread { id comments(first: 1) { nodes { url } } }
  }
}`;

export const pendingReviewCalls = ({
  graphqlData,
}: Gh): Pick<CodeHost, 'addPendingReviewComment'> => ({
  async addPendingReviewComment(repo, number, comment) {
    const [owner, name] = repo.split('/');
    const options = { timeout: 30000, maxBuffer: 8 * 1024 * 1024 };
    const found = await graphqlData<{
      viewer: { login: string };
      repository: {
        pullRequest: {
          id: string;
          reviews: { nodes: { id: string; author: { login: string } | null }[] };
        } | null;
      } | null;
    }>(FIND, { owner, name, number }, options);
    const pr = found.repository && found.repository.pullRequest;
    if (!pr) {
      return null;
    }
    const mine = (pr.reviews.nodes || []).find(
      (pending) => pending.author && pending.author.login === found.viewer.login,
    );
    let review = mine && mine.id;
    let started = false;
    if (!review) {
      const created = await graphqlData<{
        addPullRequestReview: { pullRequestReview: { id: string } };
      }>(START, { pr: pr.id }, options);
      review = created.addPullRequestReview.pullRequestReview.id;
      started = true;
    }
    const added = await graphqlData<{
      addPullRequestReviewThread: { thread: { comments: { nodes: { url: string }[] } } | null };
    }>(
      THREAD,
      {
        review,
        path: comment.path,
        line: comment.line,
        side: comment.side === 'L' ? 'LEFT' : 'RIGHT',
        body: comment.body,
      },
      options,
    );
    const node =
      added.addPullRequestReviewThread.thread &&
      added.addPullRequestReviewThread.thread.comments.nodes[0];
    return { review: review as string, started, url: node ? node.url : null };
  },
});

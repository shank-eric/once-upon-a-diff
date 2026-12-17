// The one write to GitHub: a comment into the pending review; it never submits, posts alone, approves or touches Viewed.
import { github } from '@once-upon-a-diff/foundation/gh';

/** Adds the draft to the reviewer's pending review on repo ("owner/name") #number, starting one when there's none. */
export async function addToPendingReview(
  repo: string,
  number: number | string,
  draft: {
    path?: string | null;
    line?: number | string | null;
    side?: string;
    body?: string | null;
  },
): Promise<{ review: string; started: boolean; url: string | null }> {
  const [owner, name] = String(repo).split('/');
  if (!owner || !name) {
    throw Object.assign(new Error('the story has no repo'), { status: 400 });
  }
  if (!draft.path || !(Number(draft.line) > 0)) {
    throw Object.assign(
      new Error('only line comments can go into a review; copy this one instead'),
      { status: 400 },
    );
  }
  const body = String(draft.body || '').trim();
  if (!body) {
    throw Object.assign(new Error('the draft is empty'), { status: 400 });
  }

  const added = await github.addPendingReviewComment(repo, Number(number), {
    path: draft.path,
    line: Number(draft.line),
    side: draft.side === 'L' ? 'L' : 'R',
    body,
  });
  if (!added) {
    throw Object.assign(new Error(`couldn't find ${repo}#${number}`), { status: 404 });
  }
  return added;
}

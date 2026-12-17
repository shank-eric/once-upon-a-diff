import { reviewBranch } from '@once-upon-a-diff/stories/local-story';
import { recordFix } from '@once-upon-a-diff/core/features/runs/service';
import { carryApproval } from '@once-upon-a-diff/core/features/review/carry-approval';
import { cardForTold, recordStoryCard } from '@once-upon-a-diff/core/features/cards/story-card';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { Call } from '../types.ts';

/** POST {card}: Review, a storyless review of the card's branch, and its page link. The card shows no story, so the new one takes its slot. */
export async function review({ app, body, send }: Call) {
  const id = parseBody('boardReview', body).card;
  const card = (await app.board.snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((one) => one.id === id);
  if (!card) {
    throw new HttpError(404, 'no card with that id');
  }
  if (!card.review) {
    throw new HttpError(409, 'that card has no branch to review without a story');
  }
  let made: { id: string };
  try {
    made = reviewBranch({ home: app.home, ...card.review });
    const told = {
      id: made.id,
      title: card.title,
      repo: card.repo ?? null,
      branch: card.review.branch,
    };
    const named = cardForTold(app.home, told, {});
    if (named) {
      recordStoryCard(app.home, { story: made.id, card: named, takeSlot: true });
    }
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
  app.board.refresh(); // a click: the page's next poll waits for the build with the card's story
  return send(200, { url: app.links.story(made.id), story: made.id });
}

/** The session id a fix recorded from the board is filed under: the board is no Claude session. */
const BOARD_SID = '00000000';

/** POST {card}: Record as fix, the tip of a branch that moved outside every run as a done fixer run on its card. */
export async function recordFixOf({ app, body, send }: Call) {
  const id = parseBody('boardRecordFix', body).card;
  const card = (await app.board.snapshot()).lanes
    .flatMap((lane) => lane.cards)
    .find((one) => one.id === id);
  if (!card) {
    throw new HttpError(404, 'no card with that id');
  }
  if (!card.outside) {
    throw new HttpError(409, 'that card has no change outside a run to record');
  }
  const { sha, branch, repo, path: checkout } = card.outside;
  let found: Awaited<ReturnType<typeof recordFix>>;
  try {
    found = await recordFix(app.home, {
      repo,
      branch,
      sha,
      checkout,
      task: `recorded from the board: ${branch} changed outside a run`,
      sid: BOARD_SID,
      by: 'board',
    });
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
  if (found.finished) {
    carryApproval(app.home, found.finished);
  }
  app.board.refresh(); // a click: the page's next poll waits for the build without "changed outside a run"
  return send(200, { ok: true, run: found.run, covered: found.covered });
}

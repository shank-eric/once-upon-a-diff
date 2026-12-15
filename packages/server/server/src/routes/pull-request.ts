/*
 * Create pull request on a local story's page (core/src/features/publishing/pull-request.ts): GET .../pr says where the branch
 * stands, and POST .../pr {action: 'push', head_sha} pushes it, only from the reviewer's click in the confirm box (Create pull request, or Push for a branch whose open PR is behind it).
 * The page opens the PR itself on GitHub's compare page. On a storyless review the click is the approval, so it pushes only the head
 * the page showed, by its sha (`<sha>:refs/heads/<branch>`), and then tracks origin's branch. A branch that has moved past
 * it is refused until Review on its card re-pins the review to the new tip, and a commit made after that check still
 * can't go out. The reviewer opens the PR on GitHub, so the bridge learns its number from gh: whenever a view of the
 * story's branch shows an open PR opened after the story's bound storyteller parked, that run finishes ("PR #N opened",
 * core's approve-runs.ts); a fork's PR of the same branch name is not the branch's PR (adapters' openPulls).
 */
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { HttpError } from '../request.ts';
import { localOnly, oncePerStory } from './story-guards.ts';
import { parseBody } from '../validate.ts';
import { storyRepo } from '@once-upon-a-diff/stories/meta';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { requireWorktree } from '@once-upon-a-diff/stories/git-dir';
import { finishStoryRunsOnPr } from '@once-upon-a-diff/core/features/review/approve-runs';
import { lookForPush } from '@once-upon-a-diff/core/features/review/approve-on-push';
import {
  prView,
  pushBlocker,
  pushBranch,
} from '@once-upon-a-diff/core/features/publishing/pull-request';
import type { PrDraft, PrPushAnswer, PrView } from '@once-upon-a-diff/contracts/types';
import { isStoryless } from '@once-upon-a-diff/stories/local-story';
import type { LocalMeta, ServedStory } from '@once-upon-a-diff/stories/types';
import type { App, Call, StoryRoute } from '../types.ts';

const NOT_LOCAL = 'a PR story already has its pull request';

const draftOf = (app: App, story: ServedStory) =>
  app.stories.readState<PrDraft | null>(story.id, PR_DRAFT_FILE, null);

/** A view that shows an open PR the reviewer opened: the story's bound storyteller, parked for its review, is done. */
function finishOnPull(app: App, story: ServedStory, seen: PrView) {
  if (!seen.pull) {
    return;
  }
  const finished = finishStoryRunsOnPr(
    app.home,
    { id: story.id, repo: storyRepo(story.meta), branch: story.meta.branch || null },
    seen.pull,
    app.log,
  );
  if (finished) {
    app.board.refresh();
  }
}

async function view({ app, send }: Call, story: ServedStory) {
  localOnly(story, NOT_LOCAL);
  const seen = await prView(story.meta, draftOf(app, story));
  finishOnPull(app, story, seen);
  return send(200, seen);
}

async function push({ app, body: raw, send }: Call, story: ServedStory) {
  localOnly(story, NOT_LOCAL);
  const body = parseBody('prPush', raw);
  return oncePerStory(story.id, async () => {
    const before = await prView(story.meta, draftOf(app, story));
    const blocker = pushBlocker(before, body.head_sha);
    if (blocker) {
      throw new HttpError(409, blocker);
    }
    // a storyless review: the diff the page drew is what was approved, so the branch must still be at it
    const storyless = isStoryless(story.dir);
    const shown = (story.meta as LocalMeta).head_oid;
    if (storyless && (!shown || before.head_sha !== shown)) {
      throw new HttpError(409, 'the branch moved: click Review on its card to see the new commits');
    }
    const branch = before.branch as string;
    if (before.remote.state === 'same') {
      finishOnPull(app, story, before);
      return send(200, { output: 'Already on GitHub: nothing to push.', view: before });
    }
    app.log(`pushing ${branch} for ${story.id}, from the page's Create pull request or Push box`);
    let output: string;
    try {
      // a storyless review pushes the very commit the page showed, never whatever the branch holds by then
      output = await pushBranch(
        requireWorktree(story.id, story.meta),
        branch,
        storyless ? shown : null,
      );
    } catch (err) {
      throw new HttpError(502, (err as Error).message);
    }
    // the PR's head moved (its checks and approvals with it): ask GitHub again at the board's next build
    const repo = storyRepo(story.meta);
    if (repo) {
      app.autoReview.refresh({ repo, branch });
    }
    if (!storyless) {
      const { home, stories, inbox, log: warn } = app;
      await lookForPush({ home, stories, inbox, warn }, story.id, { assumeMoved: true }).catch(
        () => false,
      );
    }
    app.board.refresh();
    const answer: PrPushAnswer = {
      output,
      view: await prView(story.meta, draftOf(app, story)),
    };
    finishOnPull(app, story, answer.view);
    return send(200, answer);
  });
}

export const pullRequestRoutes: StoryRoute[] = [
  { route: ROUTES.prView, handle: view },
  { route: ROUTES.prPush, handle: push },
];

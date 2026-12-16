/** The cards: a session that is not on a branch of its own and a work (PR or branch). card-columns.ts puts each in a column. */
import { canonicalRepo } from '@once-upon-a-diff/terms/ids';
import { speakingSessions } from '@once-upon-a-diff/terms/listed-sessions';
import type {
  BoardCard,
  BoardSession,
  InboxLocalStory,
  InboxStory,
  PrInfo,
} from '@once-upon-a-diff/contracts/types';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { laneOf } from './lanes.ts';
import { NO_PARENT } from './agents.ts';
import type { BuildContext, SessionView, Work } from './types.ts';
import { isOver, isShown, isUnconfirmed, openPrAhead, prOf } from './pr-card.ts';
import {
  aheadStoryOf,
  buildingOf,
  localToReview,
  storylessCheckout,
  storyView,
  type CardFacts,
} from './story-card.ts';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';

export { UNCONFIRMED_MS } from './pr-card.ts';
export { isStorylessReview, type CardFacts } from './story-card.ts';
export { placeCards } from './card-columns.ts';

/**
 * A card for a session that is not on a branch of its own. `placed` is the repo and branch its runs' card is on, when they
 * name one: the card sits there (so that card's started item and runs ride on it) while the session's view keeps its checkout.
 */
export function sessionCard(
  session: LiveSession,
  view: SessionView,
  repo: string | null,
  placed?: { repo: string | null; branch: string },
): BoardCard {
  const where = placed ?? { repo, branch: view.card.branch };
  return {
    id: session.session,
    kind: 'session',
    title: view.card.title,
    repo: where.repo,
    branch: where.branch,
    lane: laneOf(session.cwd, where.repo),
    column: 'idle',
    detail: null,
    since: null,
    pr: null,
    story: null,
    building: null,
    sessions: [view.card],
    agents: [],
    parent: null,
    focus_session: view.card.id,
    can_focus: view.card.focus,
    listening: null,
    build: null,
  };
}

interface Shown {
  pr: PrInfo | null;
  story: InboxStory | InboxLocalStory | null;
  building: BoardCard['building'];
}

function shownOf(ctx: BuildContext, work: Work): Shown {
  let pr = prOf(ctx, work);
  let story: InboxStory | InboxLocalStory | null = work.story ?? work.local;
  if (pr && isOver(pr, work, ctx.nowMs, ctx.settings.doneHours)) {
    pr = null;
    story = null;
  }
  const building = buildingOf(ctx, work, story);
  if (pr && !isShown(pr, { story: !!story || work.built, building: !!building })) {
    // someone else's PR with nothing for you in it: not on the board, though a session of yours on its branch still is
    pr = null;
    story = null;
  }
  return { pr, story, building };
}

const isKnownWork = (facts: CardFacts, work: Work, { pr, story, building }: Shown): boolean =>
  (!!pr && (pr.mine || pr.review_requested || !!story || work.built || !!building)) ||
  localToReview(facts, work, story, pr);

function workCardOf(
  ctx: BuildContext,
  facts: CardFacts,
  work: Work,
  {
    pr,
    story,
    building,
    ahead,
    branch,
  }: Shown & { ahead: BoardCard['ahead']; branch: string | null },
): BoardCard {
  const sessions = work.sessions.map((view) => view.card);
  return {
    id: work.key,
    kind: 'work',
    title: pr?.title || story?.title || work.branch || work.key,
    repo: work.repo,
    branch,
    lane: canonicalRepo(work.repo) ?? NO_PARENT,
    column: 'idle',
    detail: null,
    since: null,
    pr,
    ...(isUnconfirmed(ctx, work, pr) ? { pr_unconfirmed: true as const } : {}),
    ahead,
    story: storyView(story, facts, pr),
    building,
    sessions,
    agents: [],
    parent: null,
    ...focusOf(sessions),
    listening: null,
    build: null,
    // a storyless review's checkout, for Review again (listeners.ts reviewFor keeps it while it applies)
    ...(storylessCheckout(facts, story, pr, work) ?? {}),
  };
}

/** A card for a work, or null when there is nothing left to show on it (a PR closed, or merged long ago, with no session). */
function workCard(ctx: BuildContext, facts: CardFacts, work: Work): BoardCard | null {
  const { pr, story: shownStory, building } = shownOf(ctx, work);
  const branch = work.branch ?? pr?.branch;
  const ahead = openPrAhead(ctx, facts, work, { pr, branch });
  const story = aheadStoryOf(facts, ahead, pr) ?? shownStory;
  if (!work.sessions.length && !isKnownWork(facts, work, { pr, story, building })) {
    return null;
  }
  return workCardOf(ctx, facts, work, { pr, story, building, ahead, branch: branch ?? null });
}

/** The session a click on a card brings to the front: one waiting on you, else a busy one, else the first. */
export function focusOf(all: BoardSession[]): { focus_session: string | null; can_focus: boolean } {
  const sessions = speakingSessions(all);
  const pick =
    sessions.find((session) => session.status === 'waiting') ||
    sessions.find((session) => session.status === 'working') ||
    sessions.find((session) => session.focus) ||
    sessions[0];
  return { focus_session: pick?.id ?? null, can_focus: pick?.focus ?? false };
}

/** A Done card of a merged PR links to its story, once the columns are decided: the link is all the story gives it. */
export function linkMergedStories(cards: BoardCard[], works: Map<string, Work>): void {
  for (const card of cards) {
    const work = card.kind === 'work' && card.column === 'done' ? works.get(card.id) : undefined;
    if (work?.mergedStory && work.repo && work.number && !card.story) {
      card.story = {
        id: work.mergedStory,
        kind: 'pr',
        url: prUrl(work.repo, work.number, 'files'),
        reviewed: true,
        unread: false,
        unread_answers: 0,
        approved_at: null,
      };
    }
  }
}

/** The cards of the works, after the sessions' own: PR details from what GitHub last said. A work with nothing left to show has none. */
export function buildCards(
  ctx: BuildContext,
  facts: CardFacts,
  works: Map<string, Work>,
  sessionCards: BoardCard[],
): BoardCard[] {
  const cards: BoardCard[] = [...sessionCards];
  for (const work of works.values()) {
    const card = workCard(ctx, facts, work);
    if (card) {
      cards.push(card);
    }
  }
  return cards;
}

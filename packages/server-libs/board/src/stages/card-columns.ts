import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { decidesColumn } from '@once-upon-a-diff/terms/listed-sessions';
import { handMarkedAt } from '@once-upon-a-diff/stories/story-state';
import { columnOf, countsAhead } from '../columns/index.ts';
import type { BoardCard, BoardSession } from '@once-upon-a-diff/contracts/types';
import { gateText, plural, shortSha } from '@once-upon-a-diff/terms/text';
import { holdsWaiting } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { Moved } from './moved.ts';
import type { StoryFacts } from './types.ts';
import type { Launched } from './dispatching.ts';

const earliest = (times: (string | null | undefined)[]): string | null =>
  times.filter((time): time is string => !!time).sort()[0] ?? null;

/** What the card says while a session works on the PR's story. */
const BUILDING_TEXT = {
  build: 'building story',
  update: 'updating story',
  rebuild: 'rebuilding story',
  fix: 'fixing the code',
  write: 'writing story',
} as const;

/** What a card's column is worked out from (columns/index.ts columnOf). */
function columnInputOf(
  card: BoardCard,
  built: StoryFacts | undefined,
  moved: Moved | undefined,
  launched: Launched | undefined,
): Parameters<typeof columnOf>[0] {
  // an auto-mark carries the time the bridge noticed, so only a mark by hand counts as your activity
  const manual = handMarkedAt(built, card.story?.kind === 'local');
  return {
    sessions: card.sessions,
    agents: card.agents,
    pr: card.pr,
    story: card.story
      ? {
          reviewed: card.story.reviewed,
          manualReviewedAt: manual,
          unread: card.story.unread,
          answered: card.story.unread_answers,
          local: card.story.kind === 'local',
          approved: !!card.story.approved_at,
          landed: !!card.landed,
        }
      : null,
    building: !!card.building,
    moved: !!moved,
    ahead: countsAhead(card.pr, card.ahead),
    launched: launched && { running: launched.running.length },
  };
}

/** The sessions that have a say in a card's column and so in its line and since: a listed one has none. */
const deciding = (card: BoardCard): BoardSession[] => card.sessions.filter(decidesColumn);

/** What a card in Waiting says: the session's question, from when it started waiting. */
function placeWaiting(card: BoardCard): void {
  const asking = deciding(card).find((session) => session.status === 'waiting');
  const waitingAgent = card.agents.find(holdsWaiting);
  card.detail = asking?.detail || null;
  card.since = earliest([
    ...deciding(card)
      .filter((one) => one.status === 'waiting')
      .map((one) => one.since),
    waitingAgent?.ended_at,
  ]);
}

/** A failed agent on the card says which one and since when; a session-only error keeps the session's own line. */
function placeError(card: BoardCard): void {
  const failedAgent = card.agents.find((agent) => agent.state === 'failed');
  const first = deciding(card)[0];
  card.detail = failedAgent ? `${failedAgent.name} failed` : first?.detail || null;
  card.since = failedAgent ? failedAgent.ended_at : (first?.since ?? null);
}

/** A card in Checks names its gates. */
function placeChecks(card: BoardCard, moved?: Moved): void {
  const gated = card.agents.filter((agent) => agent.gate);
  card.detail = gated.map(gateText).join(', ');
  if (!gated.length && moved) {
    card.detail = `retell owed: ${movedText(moved)}`;
  }
  card.since = earliest(
    gated.map((agent) =>
      agent.gate?.kind === 'review' || agent.gate?.kind === 'story' || agent.gate?.kind === 'test'
        ? agent.started_at
        : agent.ended_at,
    ),
  );
}

/** A card in Working says what is going on: a build, a session's line, the move past its story, or the agents it launched. */
function placeWorking(
  card: BoardCard,
  moved: Moved | undefined,
  launched: Launched | undefined,
): void {
  const busy = deciding(card).find((session) => session.status === 'working');
  card.detail = card.building
    ? BUILDING_TEXT[card.building.kind]
    : busy?.detail || (moved ? movedText(moved) : null) || launchedText(launched);
  card.since = earliest([
    card.building?.since,
    ...(launched?.running ?? []).map((one) => one.started?.toISOString()),
    ...deciding(card)
      .filter((one) => one.status === 'working')
      .map((one) => one.since),
    ...card.agents.filter((one) => one.state === 'running').map((one) => one.started_at),
  ]);
}

/** A card in Ready only because an agent says [review] (no story on it yet) says so, from the agent's line. */
function placeReady(card: BoardCard, built: StoryFacts | undefined): void {
  const parked = card.agents.find((agent) => agent.review);
  card.since = built?.built_at ?? parked?.ended_at ?? null;
  if (!built && parked) {
    card.detail = parked.outcome;
  }
}

function placeDone(card: BoardCard): void {
  card.since = card.landed?.at ?? card.pr?.merged_at ?? card.story?.approved_at ?? null;
}

function placeBack(card: BoardCard): void {
  card.since = card.pr?.others_at ?? null;
}

function placeOther(card: BoardCard): void {
  const first = deciding(card)[0];
  card.detail = first?.detail || null;
  card.since = first?.since ?? null;
}

function placeByColumn(
  card: BoardCard,
  built: StoryFacts | undefined,
  moved: Moved | undefined,
  launched: Launched | undefined,
): void {
  switch (card.column) {
    case 'waiting':
      placeWaiting(card);
      break;
    case 'error':
      placeError(card);
      break;
    case 'checks':
      placeChecks(card, moved);
      break;
    case 'working':
      placeWorking(card, moved, launched);
      break;
    case 'done':
    case 'ship':
      placeDone(card);
      break;
    case 'back':
      placeBack(card);
      break;
    case 'ready':
      placeReady(card, built);
      break;
    default:
      placeOther(card);
  }
}

/** Sets a session or work card's column, detail and `since`, once its agents are on it. */
function placeCard(
  card: BoardCard,
  byStory: Map<string, StoryFacts>,
  moved: Moved | undefined,
  launched: Launched | undefined,
): void {
  const built = card.story ? byStory.get(card.story.id) : undefined;
  card.column = columnOf(columnInputOf(card, built, moved, launched));
  placeByColumn(card, built, moved, launched);
}

/** What a session's card says when it is Working only because agents it launched run: how many, and the first few by name. */
function launchedText(launched: Launched | undefined): string | null {
  const running = launched?.running ?? [];
  if (!running.length) {
    return null;
  }
  const names = running.slice(0, 3).map((one) => one.name);
  return `${plural(running.length, 'agent')} running: ${names.join(', ')}${running.length > 3 ? ', …' : ''}`;
}

/** What a card says when it is Working only because its branch moved past its story (stages/moved.ts). */
const MOVED_TEXT = 'branch moved past its story';
const OUTSIDE_TEXT = 'changed outside a run';

/** The detail of a moved card: no run behind the tip, a finished fixer behind it (the story needs retelling), or a run still going. */
const movedText = ({ covering }: Moved): string => {
  if (!covering) {
    return OUTSIDE_TEXT;
  }
  return covering.state === 'done' && covering.result?.commit
    ? `fixed in ${shortSha(covering.result.commit)}, story not retold`
    : MOVED_TEXT;
};

const isOutsideMove = (card: BoardCard, move: Moved | undefined): move is Moved =>
  !!move && !move.covering && (card.column === 'working' || card.column === 'checks');

/**
 * Sets each session or work card's column, detail and `since`, once its agents are on it. `moved` holds the cards whose branch
 * moved past their story's told commit (stages/moved.ts); `launched` the agents each session launched (stages/dispatching.ts).
 */
export function placeCards(
  cards: BoardCard[],
  byStory: Map<string, StoryFacts>,
  moved: Map<BoardCard, Moved> = new Map(),
  launched: Map<string, Launched> = new Map(),
): void {
  for (const card of cards) {
    if (card.kind !== 'agent') {
      const move = moved.get(card);
      // only a session's own card counts the agents it launched: a work card has its agents nested in it already
      placeCard(
        card,
        byStory,
        move,
        card.kind === 'session' ? launched.get(card.id.slice(0, 8)) : undefined,
      );
      if (isOutsideMove(card, move) && hasRepoAndBranch(card)) {
        card.outside = { sha: move.tip, branch: card.branch, repo: card.repo, path: move.path };
      }
    }
  }
}

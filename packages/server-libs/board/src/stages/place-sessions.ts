/** Where each live session goes: set aside, on its branch's work, or a card of its own. */
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import { sessionCard } from './cards.ts';
import { laneOf } from './lanes.ts';
import { selfSessions, openSessions, sessionHomes } from './self-runs.ts';
import { liveEditors } from './editors.ts';
import { launchedBy } from './dispatching.ts';
import { isOpenWork, workForBranch } from './session-work.ts';
import {
  isResearching,
  isStray,
  learn,
  setAside,
  trackSession,
  sessionViewOf,
  type One,
  type Placement,
  type Sorting,
} from './session-sorting.ts';
import type { LiveFacts, PlacedSessions, SeenSession, SessionFacts } from './sessions.ts';
import type { BuildContext, Work } from './types.ts';

// `thought` outlives a build that sees the session not working (a tab status ahead of the registry, an untrusted scan)
// until the session is at rest, so the move to Research is not lost to one such build
function markThinking(sort: Sorting, one: One): void {
  const { session, view, entry, tracked, status } = one;
  if (sort.live.trusted && status === 'working' && !sort.withRun.has(session.session.slice(0, 8))) {
    view.card.thinking = true;
  }
  entry.thought = !!view.card.thinking || (session.status === 'busy' && !!tracked?.thought);
  if (isResearching(sort, one)) {
    view.card.researched = true;
  }
}

// a session joined to a card whose branch has no work, and another session checked out on that branch, are one card
function sameCardOf(
  sort: Sorting,
  made: BoardCard,
  placed: Placement['placed'],
): BoardCard | undefined {
  return sort.sessionCards.find((card) => {
    const mine = sort.joinedCards.get(card);
    if (placed && mine) {
      return mine === placed.card;
    }
    return (placed || mine) && card.branch === made.branch && sameRepo(card.repo, made.repo);
  });
}

/** A session standing alone is a card of its own, unless it has had no prompt yet: then it is a chip in the Blank strip. */
function placeAlone(sort: Sorting, one: One, where: Placement): void {
  const { session, view, repo } = one;
  markThinking(sort, one);
  if (sort.facts.blankIds.has(session.session)) {
    sort.blankViews.push({ lane: laneOf(session.cwd, repo), view: view.card });
    return;
  }
  const made = sessionCard(session, view, repo, where.placed);
  const same = sameCardOf(sort, made, where.placed);
  if (same) {
    same.sessions.push(view.card);
  } else {
    sort.sessionCards.push(made);
    if (where.placed) {
      sort.joinedCards.set(made, where.placed.card);
    }
  }
  learn(sort, one, where, null);
  if (one.claim) {
    const learned = sort.learned[sort.learned.length - 1];
    sort.claimed.push({ card: same ?? made, view: view.card, claim: one.claim, repo, learned });
  }
}

function trackOne(sort: Sorting, session: LiveSession, index: number): One {
  const { live } = sort;
  const { status, tracked, entry, restedAt } = trackSession(sort, session);
  const repo = live.repos[index];
  sort.repoBySession.set(session.session, repo);
  const branch = live.branches[index];
  return {
    session,
    view: sessionViewOf(sort, session, status, branch),
    entry,
    tracked,
    restedAt,
    status,
    repo,
    branch,
  };
}

function placeAndClaim(sort: Sorting, one: One): Placement {
  const { session, repo, branch, status } = one;
  // only an open run's card puts it on that card's branch; a finished run's claim is listed later (claimed.ts), never for a waiting session
  const home = sort.homes.get(session.session.slice(0, 8));
  const joined = home?.open ? home : undefined;
  if (home && !joined && status !== 'waiting') {
    one.claim = home;
  }
  const placeRepo = joined ? (joined.repo ?? repo) : repo;
  const placeBranch = joined ? joined.branch : branch;
  const placed = joined && { repo: placeRepo, branch: joined.branch, card: joined.card };
  return { repo: placeRepo, branch: placeBranch, placed };
}

/** Places one live session: set aside, on its branch's work, or a card of its own. */
function placeOne(sort: Sorting, session: LiveSession, index: number): void {
  const one = trackOne(sort, session, index);
  if (setAside(sort, one)) {
    return;
  }
  const where = placeAndClaim(sort, one);
  const { repo: placeRepo, branch: placeBranch, placed } = where;
  // a registered session with no run open sits on no work's card: its runs say where its work is
  const stray = !placed && isStray(sort, session);
  if (!placeRepo || !isFeatureBranch(placeBranch) || stray) {
    placeAlone(sort, one, where);
    return;
  }
  // sessions share a card only on the same live branch, one that has a PR still open or a story; otherwise the session
  // is a card of its own, titled by the session (a branch whose PR merged or closed, or that has no PR, is no unit of work)
  const work = workForBranch(sort, session, {
    repo: placeRepo,
    branch: placeBranch,
    kickable: !placed || sameRepo(placeRepo, one.repo),
    card: placed?.card,
  });
  if (work && isOpenWork(sort.ctx, work)) {
    // thinking marks a session card of its own (a work's column would read it as Thinking)
    delete one.view.card.thinking;
    work.sessions.push(one.view);
    learn(sort, one, where, work.key);
    return;
  }
  placeAlone(sort, one, where);
}

/** What `placeSessions` reads: the build, what is live and known of the sessions, the works and the backlog. */
export interface PlaceSessionsOptions {
  ctx: BuildContext;
  live: LiveFacts;
  facts: SessionFacts;
  works: Map<string, Work>;
  seen: Map<string, SeenSession>;
  items: BacklogItem[];
}

/**
 * Sorts the live sessions: one on a branch of its own joins that branch's work, the rest are cards of their own. A session
 * whose open runs name a card goes where that card's branch is instead of where its own checkout is (`sessionHomes`), which
 * is how a session in a main checkout joins the work it launched agents on. A session only a finished run's claim names a card for
 * is placed as if it had no claim, and `claimed` lists it for `listClaimedSessions` (claimed.ts) to list on that card at the end.
 * `works` is changed: a session on a branch GitHub has an open PR for starts that work when none has it, a work with a
 * local story takes the PR number (or merge) GitHub reports for its branch, and the session is added to its work's
 * `sessions`. `seen` is what the last build knew of each session's status, and the answer carries what the next needs.
 */
export function placeSessions({
  ctx,
  live,
  facts,
  works,
  seen,
  items,
}: PlaceSessionsOptions): PlacedSessions {
  const { nowMs } = ctx;
  const researchMs = ctx.settings.finishedWaitMinutes * 60 * 1000;
  const { agents, trusted } = live;
  const sort: Sorting = {
    ctx,
    live,
    facts,
    works,
    seen,
    researchMs,
    // a session that has registered a run of its own (`agent start --self`) is not guessed onto a branch's card; with no run
    // open it is a card of its own, Thinking while it is busy. Any busy session with no run open under its id is Thinking too,
    // when it would be a card of its own anyway (self-runs.ts); one on a work card stays there. Both only on a sound scan.
    own: selfSessions(agents),
    withRun: openSessions(agents),
    // a session that launched agents is never in Research: its agents are its work, and its card is Working while one runs
    launched: launchedBy(agents, nowMs),
    // where each session's runs say its work is, computed once; an unsound scan changes nothing
    homes: trusted ? sessionHomes(agents, items) : new Map(),
    // an editor's own session is in the editors strip, busy or not: never a card or a listener
    editorSessions: new Set(liveEditors(live.editors, live.live).map((editor) => editor.session)),
    quietViews: [],
    pin: { found: null },
    blankViews: [],
    editorViews: [],
    sessionCards: [],
    joinedCards: new Map(),
    claimed: [],
    repoBySession: new Map(),
    next: new Map(),
    learned: [],
  };
  live.live.forEach((session, index) => placeOne(sort, session, index));
  return {
    sessionCards: sort.sessionCards,
    quietViews: sort.quietViews,
    blankViews: sort.blankViews,
    editorViews: sort.editorViews,
    pin: sort.pin.found,
    repoBySession: sort.repoBySession,
    seen: sort.next,
    launched: sort.launched,
    joinedCards: new Map([...sort.joinedCards].map(([card, id]) => [id, card])),
    claimed: sort.claimed,
    learned: sort.learned,
  };
}

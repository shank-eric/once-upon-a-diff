import path from 'node:path';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import type {
  BoardBuild,
  BoardCard,
  BoardListenerRepo,
  BoardReview,
  BoardSession,
} from '@once-upon-a-diff/contracts/types';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import { hasRepoAndBranch } from '@once-upon-a-diff/terms/repo-branch';
import { decidingFirst } from '@once-upon-a-diff/terms/listed-sessions';

export interface ListeningInput {
  home: string;
  now: number;
  parents: Map<number, number>;
  sessionByPid: Map<number, string>;
  /** every live session on the board, the voice session too, by id */
  sessions: Map<string, BoardSession>;
  /** each live session's repo (owner/name), for picking one to start a listener in */
  repoOf: Map<string, string | null>;
  /** sessions that may be typed into: not busy, not waiting on you */
  idle: Set<string>;
  /** the listener sessions that are busy (a turn, a request being handled, other tasks): the lane says so */
  busy: ReadonlySet<string>;
  /** sessions that take no new job (Start listening): the voice session and any that already listens */
  apart: ReadonlySet<string>;
}

export function listenCandidates(
  repo: string,
  input: ListeningInput,
  skip: ReadonlySet<string> = new Set(),
): BoardListenerRepo['candidates'] {
  return candidatesWhere(input, skip, (id) => {
    const owner = input.repoOf.get(id);
    return !!owner && sameRepo(owner, repo);
  });
}

/** Whether `dir` is `root` or inside it. */
export const withinDir = (dir: string, root: string): boolean =>
  dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

export function listenCandidatesIn(
  dir: string,
  input: ListeningInput,
  skip: ReadonlySet<string> = new Set(),
): BoardListenerRepo['candidates'] {
  return candidatesWhere(input, skip, (id) => {
    const cwd = input.sessions.get(id)?.cwd;
    return !!cwd && withinDir(cwd, dir);
  });
}

function candidatesWhere(
  input: ListeningInput,
  skip: ReadonlySet<string>,
  match: (id: string) => boolean,
): BoardListenerRepo['candidates'] {
  return [...input.idle]
    .filter(
      (id) => !skip.has(id) && !input.apart.has(id) && match(id) && input.sessions.get(id)?.focus,
    )
    .map((id) => {
      const view = input.sessions.get(id);
      return {
        id,
        title: view?.title ?? id,
        status: view?.status === 'done' ? ('done' as const) : ('idle' as const),
        since: view?.since ?? null,
      };
    })
    .sort(
      (first, second) =>
        (Date.parse(second.since || '') || 0) - (Date.parse(first.since || '') || 0),
    );
}

const SAFE_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
/** Typed into a terminal inside backticks: nothing that could end the line or the quote. */
const safePath = (dir: string): boolean =>
  dir.startsWith('/') &&
  dir.length <= 500 &&
  [...dir].every((char) => {
    const code = char.codePointAt(0) as number;
    if (code < 32 || (code >= 127 && code <= 159) || char === '`') {
      return false;
    }
    return char === ' ' || !/\s/u.test(char);
  });

/** Whether the card has a story built (a storyless review counts as none). */
export function hasStory(card: BoardCard): boolean {
  return !!card.story && !card.story.storyless;
}

const isStorylessWork = (card: BoardCard): boolean =>
  card.kind === 'work' && !hasStory(card) && card.sessions.length > 0;

function storyPrompt(card: BoardCard, repo: string): string | null {
  const number = card.pr?.number;
  if (number) {
    return `/once-upon ${prUrl(repo, number)}`;
  }
  if (card.branch && SAFE_BRANCH.test(card.branch)) {
    return `/once-upon tell the story of the unpushed commits on branch ${card.branch}`;
  }
  return null;
}

/** A finished author's commit goes to its launching session as a plain request, never the slash command. */
export function buildFor(card: BoardCard, idle: Set<string>): BoardBuild | null {
  if (card.kind === 'agent') {
    return authorBuild(card, idle);
  }
  if (!isStorylessWork(card) || !card.repo) {
    return null;
  }
  const prompt = storyPrompt(card, card.repo);
  if (!prompt) {
    return null;
  }
  const mapped = decidingFirst(card.sessions.filter((session) => session.focus));
  const free = mapped.find((session) => idle.has(session.id));
  if (free) {
    return { session: free.id, prompt, blocked: null };
  }
  return { session: null, prompt, blocked: mapped.length ? 'session busy' : 'no iTerm tab' };
}

/** Build story on a finished author's own card: typed into its launching session (`focus_session`) when that is idle. */
function authorBuild(card: BoardCard, idle: Set<string>): BoardBuild | null {
  const review = card.review;
  if (!review || !SAFE_BRANCH.test(review.branch) || !safePath(review.path)) {
    return null;
  }
  const prompt = `Build the Once Upon story of the unpushed commits on branch ${review.branch} in \`${review.path}\``;
  const launcher = card.focus_session;
  if (!launcher) {
    return { session: null, prompt, blocked: 'its session has ended' };
  }
  if (!card.can_focus) {
    return { session: null, prompt, blocked: 'no iTerm tab' };
  }
  return idle.has(launcher)
    ? { session: launcher, prompt, blocked: null }
    : { session: null, prompt, blocked: 'session busy' };
}

const isStorylessBranchCard = (card: BoardCard): boolean =>
  (card.kind === 'work' || card.kind === 'session') && !hasStory(card) && !card.pr;

function reviewPath(card: BoardCard): string | null {
  const there = card.sessions.find((session) => session.branch === card.branch);
  return there?.cwd ?? (card.story && card.review?.path) ?? null;
}

/** A storyless review (Review again re-pins it to the tip) counts as no story. */
export function reviewFor(
  card: BoardCard,
  shipped: (repo: string, branch: string) => boolean = () => false,
): BoardReview | null {
  if (
    !isStorylessBranchCard(card) ||
    !hasRepoAndBranch(card) ||
    !isFeatureBranch(card.branch) ||
    shipped(card.repo, card.branch)
  ) {
    return null;
  }
  const path = reviewPath(card);
  return path ? { branch: card.branch, path } : null;
}

/** The listen prompt Start listening types (the status API's `prompt`, shown too for typing by hand). */
export const listenPromptFor = (repo: string): string => `/once-upon-listen ${repo}`;

/** The one-story form (listenPrompt({story}).prompt). */
export const listenStoryPromptFor = (story: string): string => `/once-upon-listen --story ${story}`;

/** The line to run by hand in a session nothing can type into: the listen prompt with `--keep` (no 10-minute idle stop). */
export const listenKeepPromptFor = (repo: string): string => `${listenPromptFor(repo)} --keep`;

/** The one-story form of it. */
export const listenKeepStoryPromptFor = (story: string): string =>
  `${listenStoryPromptFor(story)} --keep`;

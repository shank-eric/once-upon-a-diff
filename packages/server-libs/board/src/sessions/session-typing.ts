import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { REPO_RE, repoOfCheckoutAsync, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StatusSource } from '@once-upon-a-diff/adapters/status-source';
import {
  liveSessions,
  type LiveSession,
} from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { hasHookFile } from '@once-upon-a-diff/adapters/claude-sessions/hook-status';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { findIt2, focusTab } from '@once-upon-a-diff/adapters/iterm';
import type { BoardData, ListenQueued } from '@once-upon-a-diff/contracts/types';
import { hookSource } from './sources.ts';
import { queueListen } from './pending.ts';
import { listenPromptFor, listenStoryPromptFor, withinDir } from './listening.ts';

/**
 * The repo a story belongs to (a PR story's, or the local story's repo), or null when its meta names none. A 404 for a
 * story that does not exist.
 */
export function storyRepoOf(stories: StoryStore, storyId: string): string | null {
  const dir = stories.dirOf(storyId);
  if (!dir) {
    throw new BoardError(404, 'no story with that id');
  }
  return storyRepo(readMeta(dir));
}

/** A local story's checkout folder, when it names one (a PR story has none here). A 404 for a story that does not exist. */
export function storyCheckoutOf(stories: StoryStore, storyId: string): string | null {
  const dir = stories.dirOf(storyId);
  if (!dir) {
    throw new BoardError(404, 'no story with that id');
  }
  const meta = readMeta(dir);
  return meta.kind === 'local' && meta.repo_path ? meta.repo_path : null;
}

export async function liveSessionOf(home: string, sessionId: string): Promise<LiveSession> {
  const session = (await liveSessions(readSettings(home).board.sessionsDir)).find(
    (live) => live.session === sessionId,
  );
  if (!session) {
    throw new BoardError(404, 'no live Claude Code session with that id');
  }
  return session;
}

/** What the status hook wrote for a session (Waiting or Done), from the test's own source when it gave one. */
export async function hookedStatus(
  home: string,
  source: StatusSource | undefined,
  session: LiveSession,
) {
  const statuses = await (source ?? hookSource(home)).statuses([session]);
  return statuses.get(session.session);
}

function typingStatus(session: LiveSession, hooked: { status: string } | undefined): string {
  return hooked?.status ?? (session.status === 'busy' ? 'working' : 'idle');
}

/** A working session takes the line only when the hook says it is not waiting on you: no word from the hook means no. */
const hookSilent = (allowBusy: boolean, hooked: unknown, home: string, sessionId: string) =>
  allowBusy && !hooked && !hasHookFile(home, sessionId);

const isBusy = (session: LiveSession, status: string): boolean =>
  session.status === 'busy' || status === 'working';

/** Throws the BoardError that says why a session is not to be typed into: busy, waiting on you, or (for the voice one) no hook word. */
export function refuseTyping(
  home: string,
  session: LiveSession,
  hooked: { status: string } | undefined,
  allowBusy: boolean,
): void {
  if (hookSilent(allowBusy, hooked, home, session.session)) {
    throw new BoardError(
      409,
      'the status hook has not written for that session, so it is not safe to type into',
    );
  }
  const status = typingStatus(session, hooked);
  if (!allowBusy && isBusy(session, status)) {
    throw new BoardError(409, 'session busy');
  }
  if (status === 'waiting') {
    throw new BoardError(409, 'the session is waiting for you');
  }
}

/** Start listening for a story: the session has to be in the story's own repo, else in its checkout folder. */
export async function listenStoryPrompt(
  stories: StoryStore,
  session: LiveSession,
  story: string,
): Promise<string> {
  if (!STORY_ID_RE.test(story)) {
    throw new BoardError(400, 'a story id is needed');
  }
  const owner = storyRepoOf(stories, story);
  if (owner) {
    if (!sameRepo(await repoOfCheckoutAsync(session.cwd), owner)) {
      throw new BoardError(409, `that session is not in a checkout of ${owner}`);
    }
    return listenStoryPromptFor(story);
  }
  const dir = storyCheckoutOf(stories, story);
  if (!dir) {
    throw new BoardError(409, 'this story has no repo or checkout to find a session by');
  }
  if (!withinDir(session.cwd, dir)) {
    throw new BoardError(409, `that session is not in ${dir}`);
  }
  return listenStoryPromptFor(story);
}

/** Start listening for a repo: the session has to be in a checkout of it. */
export async function listenRepoPrompt(session: LiveSession, repo: string | null): Promise<string> {
  if (!repo || !REPO_RE.test(repo)) {
    throw new BoardError(400, 'a repo (owner/name) is needed');
  }
  if (!sameRepo(await repoOfCheckoutAsync(session.cwd), repo)) {
    throw new BoardError(409, `that session is not in a checkout of ${repo}`);
  }
  return listenPromptFor(repo);
}

/** Build story: the prompt of the card clicked (one session can build for several), or the 409 when there is none. */
export function buildPromptOf(board: BoardData, sessionId: string, card: string | null): string {
  const cards = board.lanes.flatMap((lane) => lane.cards);
  const prompt =
    cards.find((one) => (!card || one.id === card) && one.build?.session === sessionId)?.build
      ?.prompt ?? null;
  if (!prompt) {
    throw new BoardError(409, 'there is nothing to build for that session');
  }
  return prompt;
}

/**
 * Brings a live session's iTerm tab to the front. The id is looked up among the registry's live sessions and its tab
 * found from its tty here, so nothing the page sent is run or passed on but the session id it names.
 */
export async function focusSession(home: string, sessionId: string): Promise<void> {
  const it2 = findIt2(readSettings(home).board.it2Path);
  if (!it2) {
    throw new BoardError(409, 'iTerm2 (the it2 CLI) is not set up, so there is no tab to raise');
  }
  const session = await liveSessionOf(home, sessionId);
  const failed = await focusTab(it2, session.tty);
  if (failed) {
    throw new BoardError(409, failed);
  }
}

/** Queues Start listening for the next session used in the repo's or the story's checkout: one of `repo` or `story`. */
export function queueListenFor(
  home: string,
  stories: StoryStore,
  repo: string | null,
  story: string | null,
): ListenQueued {
  if (story) {
    if (!STORY_ID_RE.test(story)) {
      throw new BoardError(400, 'a story id is needed');
    }
    const owner = storyRepoOf(stories, story);
    const checkout = owner ? null : storyCheckoutOf(stories, story);
    if (!owner && !checkout) {
      throw new BoardError(400, 'this story has no repo or checkout to find a session by');
    }
    return { ok: true, ...queueListen(home, { repo: owner, story, checkout }) };
  }
  if (!repo || !REPO_RE.test(repo)) {
    throw new BoardError(400, 'a repo (owner/name) or a story is needed');
  }
  return { ok: true, ...queueListen(home, { repo, story: null, checkout: null }) };
}

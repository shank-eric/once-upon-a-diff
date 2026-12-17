import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { findIt2, typeLine } from '@once-upon-a-diff/adapters/iterm';
import type { StatusSource } from '@once-upon-a-diff/adapters/status-source';
import {
  liveSessions,
  type LiveSession,
} from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import {
  buildPromptOf,
  focusSession,
  hookedStatus,
  listenRepoPrompt,
  listenStoryPrompt,
  liveSessionOf,
  queueListenFor,
  refuseTyping,
  storyCheckoutOf,
  storyRepoOf,
} from './session-typing.ts';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import {
  listenCandidates,
  listenCandidatesIn,
  listenKeepPromptFor,
  listenKeepStoryPromptFor,
} from './listening.ts';
import type { ListeningInput } from './listening.ts';
import type { BoardData, ListenQueued, ListenSessions } from '@once-upon-a-diff/contracts/types';

/** What Sessions asks of the board it sits beside. */
export interface SessionsFeed {
  /** the board's kept snapshot (a click costs no more than a page poll) */
  snapshot(): Promise<BoardData>;
  /** what the last build knew of the sessions, or null before the first build */
  listening(): ListeningInput | null;
  /** drop the kept snapshot: a line was typed, so the next one must look again */
  invalidate(): void;
}

export class Sessions {
  private home: string;
  private stories: StoryStore;
  private feed: SessionsFeed;
  private options: {
    /** for tests: their own tab typing */
    typeLine?: typeof typeLine;
    /** for tests: their own statuses, in place of the hook source */
    source?: StatusSource;
  };

  constructor(
    home: string,
    stories: StoryStore,
    feed: SessionsFeed,
    options: { typeLine?: typeof typeLine; source?: StatusSource } = {},
  ) {
    this.home = home;
    this.stories = stories;
    this.feed = feed;
    this.options = options;
  }

  /** Types a line into a live session's tab (the typing is `options.typeLine` in tests). Resolves to null when it worked, else why not. */
  send(it2: string, session: LiveSession, line: string): Promise<string | null> {
    return (this.options.typeLine || typeLine)(it2, session.tty, line);
  }

  /** The registry's live sessions (folders, status, tty). */
  live(): Promise<LiveSession[]> {
    return liveSessions(readSettings(this.home).board.sessionsDir);
  }

  async focus(sessionId: string): Promise<void> {
    return focusSession(this.home, sessionId);
  }

  /** `allowBusy` is for the voice session only (always mid-turn), and only when the status hook has written for it. */
  async typeable(
    sessionId: string,
    allowBusy = false,
  ): Promise<{ it2: string; session: LiveSession }> {
    const it2 = this.it2();
    if (!it2) {
      throw new BoardError(
        409,
        'iTerm2 (the it2 CLI) is not set up, so there is no tab to type into',
      );
    }
    const session = await liveSessionOf(this.home, sessionId);
    // what the status hook wrote (Waiting or Done), else the registry's busy or idle
    const hooked = await hookedStatus(this.home, this.options.source, session);
    refuseTyping(this.home, session, hooked, allowBusy);
    return { it2, session };
  }

  storyRepoOf(storyId: string): string | null {
    return storyRepoOf(this.stories, storyId);
  }

  /** Reads the board's last snapshot, so a click costs no more than a poll; `type` re-checks live status. */
  async listenSessions(repo: string): Promise<ReturnType<typeof listenCandidates>> {
    if (!REPO_RE.test(repo)) {
      throw new BoardError(400, 'a repo (owner/name) is needed');
    }
    if (!this.typing()) {
      return [];
    }
    await this.feed.snapshot();
    const known = this.feed.listening();
    return known ? listenCandidates(repo, known) : [];
  }

  /** What the Start listening routes answer for a repo: its sessions, and the line to run by hand when none can be typed into. */
  async listenOffer(repo: string): Promise<ListenSessions> {
    return {
      repo,
      sessions: await this.listenSessions(repo),
      line: listenKeepPromptFor(repo),
      typing: this.typing(),
    };
  }

  async storyListenSessions(storyId: string): Promise<ListenSessions> {
    const repo = this.storyRepoOf(storyId);
    const storyLine = listenKeepStoryPromptFor(storyId);
    if (repo) {
      return { ...(await this.listenOffer(repo)), storyLine };
    }
    const dir = storyCheckoutOf(this.stories, storyId);
    if (!dir) {
      throw new BoardError(
        400,
        'this story has no repo or checkout, so no session can be found for it',
      );
    }
    const typing = this.typing();
    if (typing) {
      await this.feed.snapshot();
    }
    return {
      repo: null,
      sessions:
        typing && this.feed.listening() ? listenCandidatesIn(dir, this.feed.listening()!) : [],
      line: storyLine,
      typing,
    };
  }

  queueListen(repo: string | null, story: string | null): ListenQueued {
    return queueListenFor(this.home, this.stories, repo, story);
  }

  /** The it2 CLI, or null: Start listening types into iTerm tabs, so without it there is only the line to run by hand. */
  private it2(): string | null {
    return findIt2(readSettings(this.home).board.it2Path);
  }

  /** Whether a line can be typed into a tab at all: the one rule `typeable` refuses by and the routes' `typing` reports. */
  private typing(): boolean {
    return this.it2() !== null;
  }

  /** The line to type: Build story's card prompt, or Start listening's for a story or a repo (the same rule as the offer, against a fresh look: a chooser can be stale). */
  private async promptFor(
    kind: 'build' | 'listen',
    session: LiveSession,
    ask: { repo: string | null; story: string | null; card: string | null },
  ): Promise<string> {
    if (kind === 'build') {
      return buildPromptOf(await this.feed.snapshot(), session.session, ask.card);
    }
    await this.feed.snapshot();
    if (this.feed.listening()?.apart.has(session.session)) {
      throw new BoardError(409, 'that session is the voice session or already listens');
    }
    return ask.story
      ? listenStoryPrompt(this.stories, session, ask.story)
      : listenRepoPrompt(session, ask.repo);
  }

  async type(
    kind: 'build' | 'listen',
    sessionId: string,
    repo: string | null,
    story: string | null = null,
    card: string | null = null,
  ): Promise<string> {
    const { it2, session } = await this.typeable(sessionId);
    const prompt = await this.promptFor(kind, session, { repo, story, card });
    const failed = await (this.options.typeLine || typeLine)(it2, session.tty, prompt);
    if (failed) {
      throw new BoardError(409, failed);
    }
    this.feed.invalidate();
    return prompt;
  }
}

import { repoListenerName } from '@once-upon-a-diff/terms/ids';
import { existsSync } from 'node:fs';
import {
  REPO_RE,
  sameRepo,
  repoOfCheckout,
  seenCheckout,
  checkoutRoot,
} from '@once-upon-a-diff/foundation/repos';
import { Inbox, type InboxEntry } from '@once-upon-a-diff/state/queues/requests/inbox';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { fixesFile } from '@once-upon-a-diff/state/queues/requests/fixes/index';
import { ownSession } from '@once-upon-a-diff/state/records/listeners/binding';
import { beat, wasStopped } from '@once-upon-a-diff/state/records/listeners/listeners';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { join } from 'node:path';
import { repoIdleMsOf, sessionWatch, stopsFile } from './auto-stop.ts';
import { repoAt, resolveStory } from './story-ref.ts';
import { waitingQuestions } from './wait-hand.ts';
import { pollMsOf } from './wait-poll.ts';
import type { Flag, WaitOptions, WaitScope } from './wait-types.ts';

const BEAT_MS = 5000;
const DEFAULT_TYPES = 'question,build_request,fix_request,approved';

export interface Listening {
  home: string;
  opts: WaitOptions;
  messages: Inbox;
  consumer: string;
  type: string;
  story: Flag;
  scope: WaitScope;
  pollMs: number;
  deadline: number;
  takesFixes: boolean;
  /** the build queue, when this wait takes build requests */
  builds: Builds | null;
  noRelay: boolean;
  owner: string | null;
  catchUp: boolean;
  autoStop: { stories: StoryStore; story: string } | null;
  repoStop: { stories: StoryStore; repo: string; startedAt: number; idleMs: number } | null;
  sessionEnded: ReturnType<typeof sessionWatch>;
  watched: string[];
  heartbeat: ReturnType<typeof setInterval>;
  backlog: InboxEntry[];
  lastLook: string | null;
  lockRaces: number;
  passedStamp: string | null;
  passedAt: number;
}

/** One listener per repo or story: its own cursor and heartbeat unless --consumer says otherwise. */
function consumerOf(opts: { consumer?: Flag; story?: Flag; repo?: Flag }): string {
  if (opts.consumer) {
    return opts.consumer as string;
  }
  if (opts.story) {
    return `story-${opts.story}`;
  }
  return opts.repo ? repoListenerName(String(opts.repo)) : 'default';
}

/** A wait run from the repo's checkout tells the bridge where that checkout is, for the next prompt. */
function noteCheckout(home: string, repo: string, cwd: string): void {
  try {
    const top = checkoutRoot(cwd);
    if (sameRepo(repoOfCheckout(top), repo)) {
      seenCheckout(home, repo, top);
    }
  } catch {
    /* not in a checkout */
  }
}

function refuseBadRepo(opts: WaitOptions): void {
  if (opts.repo && !REPO_RE.test(String(opts.repo))) {
    throw new Error('usage: once-upon wait --repo owner/name');
  }
}

function scopeOf(opts: WaitOptions, story: Flag, types: string[], owner: string | null): WaitScope {
  return {
    ...(opts.repo ? { repo: String(opts.repo) } : {}),
    ...(story ? { story: String(story) } : {}),
    // a story wait that takes build requests gets the story's rebuilds ahead of the repo's wait
    ...(story && types.includes('build_request') ? { builds: true } : {}),
    // the beat says it takes fix requests, so the panel names this session on Send
    ...(types.includes('fix_request') ? { fixes: true } : {}),
    // a wait run from the session that owns a story's agent relays that story's questions to it (binding.ts), whatever
    // it covers; the beat says which session this is, so the panel can name the agent as the one that answers
    ...(owner ? { session: owner } : {}),
    ...(opts.noRelay ? { norelay: true } : {}),
  };
}

/**
 * A story's wait has no idle stop: it keeps waiting while the story is in review and ends on its own once it is not (a
 * story that was there when it began is deleted, or is approved). A wait for a story not told yet, by its number,
 * keeps waiting for it.
 */
function storyAutoStop(home: string, opts: WaitOptions, story: Flag): Listening['autoStop'] {
  const stories = new StoryStore({ home });
  return story && !opts.noAutoStop && !opts.keep && stories.dirOf(String(story))
    ? { stories, story: String(story) }
    : null;
}

/** A repo's wait ends on its own once no page has shown one of the repo's stories for the idle window, or when the board's Stop listening asks (both logged to listeners.log). */
function repoAutoStop(home: string, opts: WaitOptions, story: Flag): Listening['repoStop'] {
  return opts.repo && !story && !opts.noAutoStop
    ? {
        stories: new StoryStore({ home }),
        repo: String(opts.repo),
        startedAt: Date.now(),
        idleMs: repoIdleMsOf(home),
      }
    : null;
}

/** A reader new to the inbox starts from now, but is handed the questions of its scope still waiting for a listener. */
function backlogOf(messages: Inbox, consumer: string): InboxEntry[] {
  messages.ensureFile();
  if (existsSync(messages.cursorFile(consumer))) {
    return [];
  }
  const { entries, offset } = messages.readFrom(0);
  messages.setCursor(consumer, offset);
  return waitingQuestions(entries);
}

export function openListening(home: string, opts: WaitOptions): Listening {
  const messages = new Inbox(home);
  refuseBadRepo(opts);
  const story: Flag = opts.story
    ? resolveStory(home, opts.story as string, () => repoAt(opts.cwd))
    : opts.story;
  const consumer = consumerOf({ consumer: opts.consumer, repo: opts.repo, story });
  if (opts.repo) {
    noteCheckout(home, opts.repo as string, opts.cwd);
  }
  const type = (opts.type as string | undefined) || DEFAULT_TYPES;
  const types = type.split(',');
  const owner = ownSession();
  const scope = scopeOf(opts, story, types, owner);
  const deadline = opts.timeout ? Date.now() + Number(opts.timeout) * 1000 : Infinity;
  const autoStop = storyAutoStop(home, opts, story);
  const repoStop = repoAutoStop(home, opts, story);
  const backlog = backlogOf(messages, consumer);
  // a catch-up doesn't start again, so it mustn't leave the story looking listened to when it hands something over
  const catchUp = !!story && Number.isFinite(deadline) && wasStopped(home, consumer);
  const marks = catchUp ? { stopped: true } : {};
  beat(home, consumer, 'waiting', { ...scope, ...marks });
  const heartbeat = setInterval(
    () => beat(home, consumer, 'waiting', { ...scope, ...marks }),
    BEAT_MS,
  );
  return {
    home,
    opts,
    messages,
    consumer,
    type,
    story,
    scope,
    pollMs: pollMsOf(opts.pollSeconds),
    deadline,
    takesFixes: types.includes('fix_request'),
    // build requests come from builds.json (queued ones, claimed as they're handed over), so none are missed or given twice
    builds: types.includes('build_request') ? new Builds(home) : null,
    noRelay: !!opts.noRelay,
    owner,
    catchUp,
    autoStop,
    repoStop,
    sessionEnded: sessionWatch(home, owner, {
      idleMs: opts.sessionIdleMs,
      fromPid: opts.sessionFromPid,
    }),
    watched: [messages.file, fixesFile(home), join(home, 'builds.json'), stopsFile(home)],
    heartbeat,
    backlog,
    lastLook: null,
    lockRaces: 0,
    passedStamp: null,
    passedAt: 0,
  };
}

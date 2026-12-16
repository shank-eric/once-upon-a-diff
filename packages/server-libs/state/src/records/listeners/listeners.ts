/**
 * Is everything connected? Listener heartbeats, and the status the panel's light
 * shows.
 *
 * Heartbeats: `once-upon wait` writes <home>/listeners/<consumer>.json every
 * ≈5s while it waits ({state: 'waiting'}), and once more when it hands a
 * question over ({state: 'handling'}), because the Claude session is busy
 * answering until it starts the next wait. A listener counts as live when a
 * waiting beat is under 15s old and its process is alive, or a handling beat
 * is under 10 minutes old. A beat also says what the wait covers: {repo} for
 * `wait --repo`, {story} for `wait --story`, neither for a wait that takes everything, and {fixes: true} when
 * it takes fix requests (../inbox/fixes.ts).
 * A story's own listener answers its questions ahead of a repo's (answeringOf).
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { sameRepo, checkoutFor } from '@once-upon-a-diff/foundation/repos';
import {
  readJson,
  readJsonCached,
  writeFileAtomic,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { activeBinding, type Binding } from './binding.ts';
import { noteListener } from './history.ts';
import { listenPrompt, storyPromptOf } from './listen-prompt.ts';
import type { Beat, Listener } from './listener-types.ts';
import type { Answering } from '@once-upon-a-diff/contracts/types';
import { pidAlive } from '@once-upon-a-diff/adapters/os';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import {
  removePending,
  removePendingWhere,
} from '@once-upon-a-diff/adapters/claude-sessions/pending-listen';
import { pendingListenKey } from '@once-upon-a-diff/terms/ids';
import {
  LISTENER_HANDLING_MS,
  LISTENER_WAITING_MS,
  LISTENING_STRETCH_MS,
} from '@once-upon-a-diff/terms/liveness';

export function beat(
  home: string,
  consumer: string,
  state: Beat['state'] = 'waiting',
  extra: Partial<Beat> = {},
): void {
  const dir = path.join(home, 'listeners');
  ensureDir(dir);
  const safe = String(consumer || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
  writeFileAtomic(
    path.join(dir, `${safe}.json`),
    JSON.stringify({ consumer, pid: process.pid, state, at: new Date().toISOString(), ...extra }),
  );
  // a queued Start listening this listener covers is moot now (a line pasted by hand, a tab that went idle): drop it, so the hook
  // does not hand it to a session that would start a second listener. A story's covers that story; a repo's, that repo; one for
  // everything, every repo's.
  if (extra.story) {
    removePending(home, pendingListenKey({ repo: null, story: extra.story }));
  } else if (extra.repo) {
    removePending(home, pendingListenKey({ repo: extra.repo, story: null }));
  } else {
    removePendingWhere(home, (key) => key.startsWith('repo-'));
  }
  // a repo-wide listener (not a story's) is what the board's Listeners lane remembers: the heartbeat is its writer
  if (extra.repo && !extra.story) {
    noteListener(home, extra.repo, consumer, { gapMs: LISTENING_STRETCH_MS });
  }
}

/** Whether the consumer's last beat is from a wait that stopped itself (or a catch-up after one). */
export function wasStopped(home: string, consumer: string): boolean {
  const safe = String(consumer || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
  return !!readJson<Beat>(path.join(home, 'listeners', `${safe}.json`))?.stopped;
}

/**
 * A session still at work on what its wait handed it (`once-upon working`) keeps its handling beat fresh, so its
 * listener stays live past LISTENER_HANDLING_MS. A waiting beat is left alone: that wait writes its own.
 */
export function touchHandling(home: string, consumer: string): void {
  const safe = String(consumer || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
  const file = path.join(home, 'listeners', `${safe}.json`);
  const last = readJson<Beat>(file); // none, or not JSON: no listener by that name
  if (last?.state === 'handling') {
    try {
      writeFileAtomic(file, JSON.stringify({ ...last, at: new Date().toISOString() }));
      if (last.repo && !last.story) {
        noteListener(home, last.repo, last.consumer, { gapMs: LISTENING_STRETCH_MS });
      }
    } catch {
      /* the beat stays as it was */
    }
  }
}

/** [{consumer, state, at, age_s, live}] newest first. */
export function listeners(home: string, now = Date.now()): Listener[] {
  const dir = path.join(home, 'listeners');
  if (!existsSync(dir)) {
    return [];
  }
  const out: Listener[] = [];
  for (const name of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const beat = readJsonCached<Beat>(path.join(dir, name));
    if (beat == null) {
      continue; // a half-written beat; skip it
    }
    out.push(listenerOf(beat, now));
  }
  return out.sort((first, second) => first.age_s - second.age_s);
}

/** The listener a beat tells: its age, and whether it is live. */
function listenerOf(beat: Beat, now: number): Listener {
  const age = now - Date.parse(beat.at);
  const live =
    beat.state === 'handling'
      ? age < LISTENER_HANDLING_MS
      : age < LISTENER_WAITING_MS && pidAlive(beat.pid);
  return {
    consumer: beat.consumer,
    pid: beat.pid,
    state: beat.state,
    at: beat.at,
    age_s: Math.round(age / 1000),
    live,
    question: beat.question || null,
    questions: Array.isArray(beat.questions) ? beat.questions : [],
    repo: beat.repo || null,
    story: beat.story || null,
    session: beat.session || null,
    no_relay: !!beat.norelay,
    builds: !!beat.builds,
    fixes: !!beat.fixes,
  };
}

/**
 * Who answers a story's questions now: a live listener for that story, else one for its repo, else a wait that
 * takes everything. {consumer, scope: 'story'|'repo'|'all'} or null. once-upon wait routes them the same way.
 */
export function answeringOf(
  live: Pick<Listener, 'consumer' | 'repo' | 'story'>[],
  { repo = null, story = null }: { repo?: string | null; story?: string | null } = {},
): Answering | null {
  const forStory = story && live.find((listener) => listener.story === story);
  if (forStory) {
    return { consumer: forStory.consumer, scope: 'story' };
  }
  const forRepo = repo && live.find((listener) => listener.repo && sameRepo(listener.repo, repo));
  if (forRepo) {
    return { consumer: forRepo.consumer, scope: 'repo' };
  }
  const forAll = live.find((listener) => !listener.repo && !listener.story);
  return forAll ? { consumer: forAll.consumer, scope: 'all' } : null;
}

/**
 * answeringOf, plus the agent when the answering listener relays the story's questions to it: a live wait that runs in
 * the session that owns the story's agent (its beat says which) relays, whatever it covers (the story, the repo or
 * everything). A listener for the story that isn't in that session answers it itself, and so keeps it.
 */
function answeringWithAgent(
  live: Pick<Listener, 'consumer' | 'repo' | 'story' | 'session' | 'no_relay'>[],
  binding: Pick<Binding, 'agent' | 'session'> | null,
  { repo = null, story = null }: { repo?: string | null; story?: string | null } = {},
): Answering | null {
  const answering = answeringOf(live, { repo, story });
  if (!answering || !binding || !binding.session) {
    return answering;
  }
  const listener = live.find((one) => one.consumer === answering.consumer);
  return listener && listener.session === binding.session && !listener.no_relay
    ? { ...answering, agent: binding.agent }
    : answering;
}

/**
 * Is a Claude session listening for this page, and the prompt that starts one. A wait with no --repo or --story
 * covers everything, a --repo wait covers that repo's stories and PRs, and a --story wait that story.
 */
export function listeningOf(
  home: string,
  { repo = null, story = null }: { repo?: string | null; story?: string | null } = {},
) {
  const all = listeners(home);
  const binding = story ? activeBinding(home, story) : null;
  const covers = (listener: Listener) =>
    (!listener.repo && !listener.story) ||
    (repo && sameRepo(listener.repo, repo)) ||
    (story && listener.story === story);
  const live = all.filter((listener) => listener.live && covers(listener));
  return {
    ok: live.length > 0,
    consumers: live.map((listener) => ({
      consumer: listener.consumer,
      state: listener.state,
      age_s: listener.age_s,
      repo: listener.repo,
      story: listener.story,
    })),
    answering: answeringWithAgent(live, binding, { repo, story }),
    // the subagent that built the story, while its binding can still be used (a stale one is ignored)
    agent: binding ? binding.agent : null,
    last_seen: all[0] ? all[0].at : null,
    start: repo
      ? `In Claude Code, in your checkout of ${repo}: /once-upon-listen ${repo}`
      : 'In Claude Code: /once-upon-listen',
    ...listenPrompt({ repo, story: repo ? null : story, checkout: checkoutFor(home, repo) }),
    story_prompt: storyPromptOf(story),
  };
}

/** What the panel's status light shows. */
export function panelStatusOf({
  home,
  version,
  story,
  repo = null,
  extensionSeen,
}: {
  home: string;
  version: string;
  story?: string | null;
  repo?: string | null;
  extensionSeen?: { at: string; origin: string } | null;
}) {
  return {
    bridge: { ok: true, version },
    story: story === undefined ? null : { ok: !!story, id: story || null },
    listening: listeningOf(home, { repo, story: story || null }),
    repo,
    extension_seen: extensionSeen || null,
  };
}

export { cliCommand, listenPrompt } from './listen-prompt.ts';
export type { Listener } from './listener-types.ts';

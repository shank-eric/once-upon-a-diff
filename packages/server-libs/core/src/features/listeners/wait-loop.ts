import { fileStamp } from '@once-upon-a-diff/adapters/stores/fs/files';
import { isLockRace } from '@once-upon-a-diff/adapters/stores/fs/lock';
import {
  filterEntries,
  type InboxEntry,
  type QuestionEntry,
} from '@once-upon-a-diff/state/queues/requests/inbox';
import { noteHanded } from '@once-upon-a-diff/state/queues/requests/conversation';
import type { Binding } from '@once-upon-a-diff/state/records/listeners/binding';
import { beat } from '@once-upon-a-diff/state/records/listeners/listeners';
import { logStop, repoStopReason, stopReason, stopRequested } from './auto-stop.ts';
import type { Printable } from './hand-over.ts';
import { noteRelayed, relaysOf } from './relay.ts';
import { beatHanding, entriesToHand, itemsFor, questionsToTake } from './wait-hand.ts';
import { inboxChange, pause, raceBackoff, untilFree } from './wait-poll.ts';
import type { Listening } from './wait-start.ts';
import type { WaitOutcome } from './wait-types.ts';

/** An idle wait only stats its files each poll; the whole pass (stories, listeners, the queues) runs once per this many polls. */
const FULL_PASS_EVERY = 15;

const stampOf = (listening: Listening): string => listening.watched.map(fileStamp).join('|');

const isQuiet = (listening: Listening, stamp: string): boolean =>
  listening.passedStamp === stamp &&
  !listening.lockRaces &&
  Date.now() - listening.passedAt < listening.pollMs * FULL_PASS_EVERY;

function timedOut(listening: Listening): WaitOutcome | null {
  if (Date.now() > listening.deadline) {
    clearInterval(listening.heartbeat);
    return { kind: 'timeout' };
  }
  return null;
}

/** A lock race on the inbox (many waits at once) reads nothing this round: the deadline and stop checks still run, and the pause before the next look grows with each race. */
function readFresh(listening: Listening): InboxEntry[] {
  try {
    const fresh = listening.messages.unread(listening.consumer, { advance: true });
    listening.lockRaces = 0;
    return fresh;
  } catch (error) {
    if (!isLockRace(error)) {
      throw error;
    }
    listening.lockRaces += 1;
    return [];
  }
}

async function handOver(
  listening: Listening,
  entries: Printable[],
  questions: QuestionEntry[],
): Promise<WaitOutcome> {
  const { home, consumer, scope, pollMs } = listening;
  clearInterval(listening.heartbeat);
  // a question of a story built by an agent this session owns goes on to the agent, from any wait here
  const relays = listening.noRelay
    ? new Map<string, Binding>()
    : relaysOf(home, entries, listening.owner);
  const own = questions.filter((question) => !relays.has(question.id));
  await untilFree(
    () =>
      noteHanded(
        home,
        own.map((question) => question.id),
        consumer,
      ),
    pollMs,
  );
  await untilFree(() => noteRelayed(home, relays, questions, consumer), pollMs);
  beatHanding({ home, consumer, scope, catchUp: listening.catchUp, entries, questions });
  return { kind: 'handed', items: itemsFor(entries, relays, consumer) };
}

async function handRound(listening: Listening): Promise<WaitOutcome | null> {
  const { home, consumer, scope, pollMs, messages } = listening;
  const fresh = readFresh(listening);
  const unread = filterEntries([...listening.backlog, ...fresh], {
    type: listening.type,
    repo: listening.opts.repo,
    story: listening.story,
  });
  listening.backlog = [];
  // from here the cursor is past these entries, so a lock race on a hand-off file tries again instead of ending the wait
  const questions = await untilFree(
    () =>
      questionsToTake({
        home,
        messages,
        consumer,
        scope,
        fresh: unread.filter((entry): entry is QuestionEntry => entry.type === 'question'),
      }),
    pollMs,
  );
  const entries = await entriesToHand({
    pollMs,
    home,
    consumer,
    scope,
    unread,
    questions,
    fixes: listening.takesFixes,
    builds: listening.builds,
    repo: (listening.opts.repo as string | undefined) || null,
    story: (listening.story as string | undefined) || null,
  });
  return entries.length ? handOver(listening, entries, questions) : null;
}

/** The session's Claude process is gone or long idle: nobody is left to hear it, whatever --keep or --no-auto-stop say. */
function sessionStop(listening: Listening): WaitOutcome | null {
  const over = listening.sessionEnded?.() ?? null;
  if (!over) {
    return null;
  }
  clearInterval(listening.heartbeat);
  logStop(listening.home, `${listening.consumer} stopped listening: ${over.reason}`);
  return { kind: 'stopped', scope: { session: over.session }, reason: over.reason };
}

/** The story's stop must hold on two looks in a row: Approve writes the story's record before it appends the `approved` line, so a look between the two sees an approval whose line the next look hands over instead. */
function storyStop(listening: Listening): WaitOutcome | null {
  const { autoStop, home, consumer, scope } = listening;
  if (!autoStop) {
    return null;
  }
  const looked = stopReason(autoStop);
  const reason = looked && looked === listening.lastLook ? looked : null;
  listening.lastLook = looked || null;
  if (!reason) {
    return null;
  }
  clearInterval(listening.heartbeat);
  logStop(home, `${consumer} stopped listening for story ${autoStop.story}: ${reason}`);
  beat(home, consumer, 'waiting', { ...scope, stopped: true }); // so a catch-up after it knows to leave no listener
  return { kind: 'stopped', scope: { story: autoStop.story }, reason };
}

function repoStop(listening: Listening): WaitOutcome | null {
  const { repoStop: stop, home, consumer } = listening;
  if (!stop) {
    return null;
  }
  const reason =
    stopRequested(home, stop.repo, stop.startedAt) ||
    (!listening.opts.keep && repoStopReason({ home, consumer, ...stop }));
  if (!reason) {
    return null;
  }
  clearInterval(listening.heartbeat);
  logStop(home, `${consumer} stopped listening for ${stop.repo}: ${reason}`);
  return { kind: 'stopped', scope: { repo: stop.repo }, reason };
}

const endOf = (listening: Listening): WaitOutcome | null =>
  timedOut(listening) ?? sessionStop(listening) ?? storyStop(listening) ?? repoStop(listening);

export async function listen(listening: Listening): Promise<WaitOutcome> {
  for (;;) {
    const stamp = stampOf(listening);
    if (isQuiet(listening, stamp)) {
      const timeout = timedOut(listening);
      if (timeout) {
        return timeout;
      }
      await inboxChange(listening.messages.file, listening.pollMs);
      continue;
    }
    listening.passedStamp = stamp;
    listening.passedAt = Date.now();
    const done = (await handRound(listening)) ?? endOf(listening);
    if (done) {
      return done;
    }
    await (listening.lockRaces
      ? pause(raceBackoff(listening.lockRaces, listening.pollMs))
      : inboxChange(listening.messages.file, listening.pollMs));
  }
}

import { isQuestionExpired } from '@once-upon-a-diff/terms/liveness';
import {
  Inbox,
  readIdList,
  writeIdList,
  type InboxEntry,
  type QuestionEntry,
} from '@once-upon-a-diff/state/queues/requests/inbox';
import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { routeQuestions } from '@once-upon-a-diff/state/queues/requests/conversation';
import { fixesToHand } from '@once-upon-a-diff/state/queues/requests/fixes/index';
import type { Binding } from '@once-upon-a-diff/state/records/listeners/binding';
import { beat, listeners } from '@once-upon-a-diff/state/records/listeners/listeners';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { stopReason } from './auto-stop.ts';
import { relayEntryMessage, relayFallback } from './relay.ts';
import type { Relayable } from './relay.ts';
import { handOverLines, relayBlock, type Printable } from './hand-over.ts';
import type { HandedItem, WaitScope } from './wait-types.ts';
import { untilFree } from './wait-poll.ts';

/** Questions a repo-wide wait left to a live story listener, kept beside its cursor to look at again. */
const deferredFile = (messages: Inbox, consumer: string) =>
  messages.cursorFile(consumer).replace(/\.json$/, '.deferred.json');

/**
 * This wait's share of the questions: new ones, plus ones it left to a story listener before. Hands back the ones
 * to take now and remembers the rest.
 */
export function questionsToTake(facts: {
  home: string;
  messages: Inbox;
  consumer: string;
  scope: WaitScope;
  fresh: QuestionEntry[];
}): QuestionEntry[] {
  const { home, messages, consumer, scope, fresh } = facts;
  const file = deferredFile(messages, consumer);
  const before = readIdList(file);
  const earlier = before.length
    ? messages
        .all()
        .filter(
          (entry): entry is QuestionEntry => entry.type === 'question' && before.includes(entry.id),
        )
    : [];
  const { take, defer } = routeQuestions(home, consumer, scope, [...earlier, ...fresh]);
  const after = defer.map((question) => question.id);
  if (after.length || before.length) {
    writeIdList(file, after);
  }
  return take;
}

/**
 * The approvals this wait takes: a story's live listener (`wait --story`) takes its story's, and a repo or catch-all wait
 * leaves them to it while it is live, so a session hears one approval once. Not held back for later: a story listener
 * was running when it was clicked.
 */
function approvalsToTake(
  home: string,
  consumer: string,
  scope: WaitScope,
  fresh: InboxEntry[],
): InboxEntry[] {
  const counting = fresh.filter((entry) => stillApproved(home, entry));
  if (!counting.length || scope.story) {
    return counting;
  }
  const storyListeners = listeners(home).filter(
    (listener) => listener.live && listener.story && listener.consumer !== consumer,
  );
  return counting.filter(
    (entry) => !storyListeners.some((listener) => listener.story === entry.story),
  );
}

/** Whether the approval a row reports still counts at the branch tip (the row itself is past the cursor, so a dropped one does not come back). A story that is gone keeps its row. */
function stillApproved(home: string, entry: InboxEntry): boolean {
  return (
    !entry.story || stopReason({ stories: new StoryStore({ home }), story: entry.story }) !== null
  );
}

/**
 * The questions among the inbox's entries with no answer yet and not expired (isQuestionExpired), oldest first. Whether one is
 * dismissed or already handed over is left to routeQuestions.
 */
export function waitingQuestions(entries: InboxEntry[], now = Date.now()): InboxEntry[] {
  const answered = new Set(
    entries.flatMap((entry) => (entry.type === 'answer' ? [entry.question] : [])),
  );
  return entries
    .filter(
      (entry) =>
        entry.type === 'question' && !answered.has(entry.id) && !isQuestionExpired(entry.at, now),
    )
    .sort((one, other) => (Date.parse(one.at) || 0) - (Date.parse(other.at) || 0));
}

/** What to print for what was handed over: each entry with its relay (if its story's agent takes it) and its lines. */
export function itemsFor(
  entries: Printable[],
  relays: Map<string, Binding>,
  consumer: string,
): HandedItem[] {
  return entries.map((entry) => {
    const bound = relays.get(entry.id);
    if (!bound) {
      return { entry, lines: handOverLines(entry) };
    }
    const message = relayEntryMessage(entry as Relayable, bound.agent);
    const fallback = relayFallback(entry as Relayable, consumer);
    return {
      entry,
      relay: { agent: bound.agent, message, fallback },
      lines: [relayBlock(bound.agent, message, fallback)],
    };
  });
}

export interface HandInput {
  home: string;
  consumer: string;
  scope: WaitScope;
  /** the inbox entries read this round, for this wait's repo and story */
  unread: InboxEntry[];
  questions: QuestionEntry[];
  /** whether this wait takes fix requests */
  fixes: boolean;
  /** the build queue, when this wait takes build requests */
  builds: Builds | null;
  repo: string | null;
  story: string | null;
  pollMs: number;
}

/** What this round hands over, in order: the questions, the approvals, the other inbox entries, then fix requests and build requests. */
export async function entriesToHand(input: HandInput): Promise<Printable[]> {
  const { home, consumer, scope, unread, questions } = input;
  const entries: Printable[] = [
    ...questions,
    // (fix requests come from fixes.json, not the inbox file)
    ...approvalsToTake(
      home,
      consumer,
      scope,
      unread.filter((entry) => entry.type === 'approved'),
    ),
    ...unread.filter(
      (entry) =>
        entry.type !== 'question' &&
        entry.type !== 'approved' &&
        (entry.type as string) !== 'fix_request',
    ),
  ];
  if (input.fixes) {
    const stories = new StoryStore({ home });
    entries.push(
      ...(await untilFree(
        () =>
          fixesToHand(home, consumer, scope, {
            inReview: (story) => stopReason({ stories, story }) === null,
          }),
        input.pollMs,
      )),
    );
  }
  const { builds, repo, story } = input;
  if (builds) {
    entries.push(
      ...(await untilFree(() => builds.toHand(consumer, { repo, story }), input.pollMs)),
    );
  }
  return entries;
}

/** What `beatHanding` needs: the wait's identity and what it hands over. */
export interface BeatHandingOptions {
  home: string;
  consumer: string;
  scope: WaitScope;
  catchUp: boolean;
  entries: Printable[];
  questions: QuestionEntry[];
}

/** The beat a wait leaves when it hands entries over: handling, or a stopped wait's when this was the catch-up the session won't start again. */
export function beatHanding({
  home,
  consumer,
  scope,
  catchUp,
  entries,
  questions,
}: BeatHandingOptions): void {
  if (catchUp) {
    // the session won't start this wait again, so the beat stays one of a stopped wait, never a handling one
    beat(home, consumer, 'waiting', { ...scope, stopped: true });
    return;
  }
  beat(home, consumer, 'handling', {
    ...scope,
    question: entries[0].id,
    questions: questions.map((question) => question.id),
  });
}

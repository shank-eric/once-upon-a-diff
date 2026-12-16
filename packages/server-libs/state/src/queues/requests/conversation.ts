/**
 * The panel's conversation around the inbox's questions: which session each was handed to, what it says it is doing,
 * and which listener a question goes to. The reviewer's marks on them (dismissed, collapsed, moved, read) are
 * question-marks.ts, re-exported here.
 *
 *   <home>/handed.json                       {<question id>: {consumer, at}}, written by `once-upon wait`
 *   <home>/asking.json                       {<question id>: {note, at, by}}, written by `once-upon asking` while a session
 *                                            works on a question, cleared by `once-upon answer`
 *
 * Routing: a question goes to a live listener for its story (`wait --story`)
 * when there is one. A repo-wide or catch-all wait leaves it alone while that
 * story listener is live, and takes it once the story listener is gone. A
 * question already handed to one session, or dismissed, isn't handed to another.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { updateJson } from '@once-upon-a-diff/adapters/stores/fs/lock';
import type { QuestionStatus } from '@once-upon-a-diff/contracts/review/types';
import {
  isQuestionExpired,
  QUESTION_RELAY_STALL_MS,
  QUESTION_STALL_MS,
} from '@once-upon-a-diff/terms/liveness';
import { listeners, type Listener } from '../../records/listeners/listeners.ts';
import { isUnread, readQaMarks } from './question-marks.ts';

export {
  QA_ACTIONS,
  UNREAD_DAYS,
  applyMarks,
  markQuestions,
  moveQuestions,
  readQaMarks,
  unreadAnswers,
  type QaMarks,
  type ReadOptions,
} from './question-marks.ts';

/** Who a wait handed each question to (handed.json). */
/** `via` is the relay wait that handed it to the agent `consumer` (binding.ts). */
type Handed = Record<string, { consumer: string; at: string; via?: string }>;

const handedFile = (home: string) => path.join(home, 'handed.json');

/** {<question id>: {consumer, at}} for every question a wait has handed over. */
export const readHanded = (home: string): Handed => readJson<Handed>(handedFile(home), {}) || {};

/** Notes that `wait` handed these questions to `consumer`, or relayed them to the agent `consumer` as `via`. */
export function noteHanded(home: string, ids: string[], consumer: string, via?: string): void {
  if (!ids.length) {
    return;
  }
  const now = new Date().toISOString();
  updateJson<Handed, void>(handedFile(home), {}, (handed) => {
    for (const id of ids) {
      handed[id] = { consumer, at: now, ...(via ? { via } : {}) };
    }
  });
}

// ---------- what a session says it is doing for a question

/** What a session last said about a question it is answering (asking.json). */
type Asking = Record<string, { note: string; at: string; by: string | null }>;

const askingFile = (home: string) => path.join(home, 'asking.json');

export const readAsking = (home: string): Asking => readJson<Asking>(askingFile(home), {}) || {};

/** A session working on a question says what it is up to (`once-upon asking`). */
export function noteAsking(home: string, id: string, note: string, session: string | null): void {
  const asking = readAsking(home);
  asking[id] = { note: note.trim().slice(0, 200), at: new Date().toISOString(), by: session };
  ensureDir(home);
  writeJsonAtomic(askingFile(home), asking);
}

/** The question is answered: its note goes. */
export function clearAsking(home: string, id: string): void {
  const asking = readAsking(home);
  if (id in asking) {
    delete asking[id];
    writeJsonAtomic(askingFile(home), asking);
  }
}

const NO_STATUS = { by: null, via: null, since: null, note: null, note_at: null };

const signOf = (time: string | undefined) => Date.parse(time || '') || 0;

/** Where a taken question stands: working, stalled once its signs of life are old and no listener is on it, or relaying. */
function stateOf(
  handed: Handed[string] | undefined,
  asking: Asking[string] | undefined,
  handling: boolean,
  now: number,
): QuestionStatus['state'] {
  // relayed, and the agent hasn't spoken yet: the owner session still has to send it
  const relaying = !!handed?.via && !asking;
  const quiet =
    now - Math.max(signOf(handed?.at), signOf(asking?.at)) >
    (relaying ? QUESTION_RELAY_STALL_MS : QUESTION_STALL_MS);
  if (quiet && !handling) {
    return 'stalled';
  }
  return relaying ? 'relaying' : 'working';
}

/** Who has a taken question, and through whom. */
const whoOf = (handed: Handed[string] | undefined, asking: Asking[string] | undefined) => ({
  by: asking?.by || handed?.consumer || null,
  via: handed?.via || null,
});

/** Since when a session has had a question, and what it said about it. */
const whatOf = (handed: Handed[string] | undefined, asking: Asking[string] | undefined) => ({
  since: handed?.at || asking?.at || null,
  note: asking?.note || null,
  note_at: asking?.at || null,
});

/**
 * A question's status from what the wait handed over and the session said since. It is working while a listener's beat
 * says it is handling this question (`handling`), or while the handover or the session's last note is under QUESTION_STALL_MS
 * old. A session that took it and went back to waiting, or went away, without answering is stalled once it has been
 * quiet that long. A listener back in `wait` is no sign of work on it. A relayed question is `relaying` until the agent
 * says something (`once-upon asking`), and stalls after QUESTION_RELAY_STALL_MS instead. One no session took is queued.
 */
function statusOf(
  handed: Handed[string] | undefined,
  asking: Asking[string] | undefined,
  handling: boolean,
  now = Date.now(),
): QuestionStatus {
  if (!handed && !asking) {
    return { state: 'queued', ...NO_STATUS };
  }
  return {
    state: stateOf(handed, asking, handling, now),
    ...whoOf(handed, asking),
    ...whatOf(handed, asking),
  };
}

/** statusOf, but a question no session took, asked (`askedAt`) QUESTION_BACKLOG_MS ago or more, is `expired`: no wait hands it over any more. */
export function questionStatus(
  taken: { handed?: Handed[string]; asking?: Asking[string]; handling: boolean },
  now = Date.now(),
  askedAt: string | null = null,
): QuestionStatus {
  const { handed, asking, handling } = taken;
  if (!handed && !asking && isQuestionExpired(askedAt, now)) {
    return { state: 'expired', ...NO_STATUS };
  }
  return statusOf(handed, asking, handling, now);
}

/**
 * The story's questions as the panel shows them: each marked dismissed or collapsed, who it went to, whether its answer
 * is unread, and for one with no answer yet its status. A question a rebuild moved shows on its new step, with the step
 * it was asked on as `asked_on`.
 */
export function withMarks<
  Q extends {
    id: string;
    at?: string;
    step?: number | null;
    chapter_key?: string | null;
    answers: { at: string }[];
  },
>(home: string, story: string, questions: Q[], now = Date.now()) {
  const marks = readQaMarks(home, story);
  const handed = readHanded(home);
  const asking = readAsking(home);
  // the questions a live listener says it is handling right now (its beat is `handling`, naming them)
  const handling = new Set(
    listeners(home, now)
      .filter((listener) => listener.live && listener.state === 'handling')
      .flatMap((listener) => [listener.question, ...listener.questions]),
  );
  return questions.map((question) => ({
    ...question,
    ...(question.id in marks.moved
      ? {
          step: marks.moved[question.id],
          asked_on: question.step ?? null,
          chapter_key: marks.moved_key?.[question.id] || null,
        }
      : {}),
    dismissed: !!marks.dismissed[question.id],
    collapsed: !!marks.collapsed[question.id],
    handed_to: handed[question.id] ? handed[question.id].consumer : null,
    unread: isUnread(question, marks, now),
    read_at: marks.read[question.id] || null,
    held: !!marks.held[question.id],
    status: question.answers.length
      ? null
      : questionStatus(
          {
            handed: handed[question.id],
            asking: asking[question.id],
            handling: handling.has(question.id),
          },
          now,
          question.at,
        ),
  }));
}

/**
 * Which of these questions `consumer` (waiting with `scope`, {repo} or {story} or neither, and `live`: listeners()) should take now:
 * {take, defer}. Deferred ones belong to a live story listener for now, and the wait looks at them again.
 * Dismissed questions, and ones handed to another session, are dropped. The ones taken are noted handed to `consumer`
 * in the same locked write as the check, so two waits can't both take one.
 */
export function routeQuestions<Q extends { id: string; story: string }>(
  home: string,
  consumer: string,
  scope: { repo?: string | null; story?: string | null; live?: Listener[] | null },
  questions: Q[],
): { take: Q[]; defer: Q[] } {
  const take: Q[] = [];
  const defer: Q[] = [];
  if (!questions.length) {
    return { take, defer };
  }
  const storyListeners = (scope.live || listeners(home)).filter(
    (listener) => listener.live && listener.story && listener.consumer !== consumer,
  );
  updateJson<Handed, void>(handedFile(home), {}, (handed) => {
    const now = new Date().toISOString();
    for (const question of questions) {
      // handed already, to another session or to this consumer name (a second wait under it), counts as taken
      if (handed[question.id] || readQaMarks(home, question.story).dismissed[question.id]) {
        continue;
      }
      const ownedByStory =
        !scope.story && storyListeners.some((listener) => listener.story === question.story);
      if (ownedByStory) {
        defer.push(question);
      } else {
        take.push(question);
        handed[question.id] ??= { consumer, at: now };
      }
    }
  });
  return { take, defer };
}

/*
 * What the list's buttons do: a mark on a question is drawn at once, then saved in the bridge, which answers with its list. The
 * last dismissal can be undone for UNDO_MS.
 */
import { plural } from '@once-upon-a-diff/terms/text';
import { latestAnswerAt, withRead } from '../question-list.ts';
import { errorText } from '../../host/error-text.ts';
import type { Act, QState } from './state.ts';
import type { PanelContext } from '../../host/context.ts';
import type {
  Question,
  QuestionMark,
  QuestionMarkExtra,
  QuestionMarksAnswer,
} from '@once-upon-a-diff/contracts/types';

const UNDO_MS = 15000;

/** What the steps need: the panel, the part's state, and the part's own draw and look. */
export interface ActEnv {
  context: PanelContext;
  memo: QState;
  render: () => void;
  refresh: () => Promise<boolean>;
}

/** What one mark action does to a question, for drawing it before the bridge answers. */
const MARK_FIELDS: Record<QuestionMark, Partial<Question>> = {
  dismiss: { dismissed: true, unread: false },
  clear: { dismissed: true, unread: false },
  read: {}, // drawn by withRead, from what the panel says it saw
  read_all: {},
  unread: { unread: true, held: true },
  restore: { dismissed: false },
  collapse: { collapsed: true },
  expand: { collapsed: false },
};

function setUndo(env: ActEnv, next: { label: string; ids: string[] } | null) {
  const { memo, render } = env;
  clearTimeout(memo.undoTimer);
  memo.undo = next;
  if (next) {
    memo.undoTimer = setTimeout(() => {
      memo.undo = null;
      render();
    }, UNDO_MS);
  }
}

/** {<question id>: its newest answer's time}: how far a read of these questions goes. */
const seenOf = (list: Question[]): Record<string, string> =>
  Object.fromEntries(
    list.flatMap((question) => {
      const latest = latestAnswerAt(question);
      return latest ? [[question.id, latest]] : [];
    }),
  );

/** Marks the memo.questions here at once, then saves the marks in the bridge and takes its list. */
export async function mark(
  env: ActEnv,
  action: QuestionMark,
  ids: string[],
  extra: QuestionMarkExtra = {},
): Promise<QuestionMarksAnswer | null> {
  const { context, memo, render, refresh } = env;
  const { opts, shell } = context;
  const fields = MARK_FIELDS[action];
  const all = action === 'clear';
  const reading = action === 'read' || action === 'read_all';
  memo.questions = memo.questions.map((question) => {
    if (!(all || ids.includes(question.id))) {
      return question;
    }
    const seen = extra.seen?.[question.id];
    if (reading) {
      return seen ? withRead(question, seen) : question;
    }
    return { ...question, ...fields };
  });
  render();
  if (!opts.markQuestions) {
    return null;
  }
  try {
    const answer = await opts.markQuestions(action, ids, extra);
    if (answer && Array.isArray(answer.questions)) {
      memo.questions = answer.questions;
      render();
    }
    return answer;
  } catch (err) {
    shell.message(`Couldn't save that: ${errorText(err)}`);
    await refresh();
    return null;
  }
}

const COUNTED: Partial<Record<Act, Parameters<PanelContext['count']>[0]>> = {
  expand: 'panel.qa.expand',
  collapse: 'panel.qa.collapse',
};

async function undoLast(env: ActEnv) {
  const ids = env.memo.undo ? env.memo.undo.ids : [];
  setUndo(env, null);
  await mark(env, 'restore', ids);
}

async function readAll(env: ActEnv) {
  // what the panel has drawn: an answer that comes in while this is on its way stays unread
  const drawn = env.memo.questions.filter((question) => question.unread);
  await mark(
    env,
    'read_all',
    drawn.map((question) => question.id),
    { seen: seenOf(drawn) },
  );
}

async function clearAll(env: ActEnv) {
  const { memo } = env;
  const ids = memo.questions
    .filter((question) => !question.dismissed)
    .map((question) => question.id);
  setUndo(env, { label: `Cleared ${plural(ids.length, 'question')}.`, ids });
  const answer = await mark(env, 'clear', ids);
  if (answer && Array.isArray(answer.cleared) && memo.undo) {
    memo.undo.ids = answer.cleared;
  }
}

async function markOne(env: ActEnv, action: QuestionMark, id: string) {
  if (action === 'dismiss') {
    setUndo(env, { label: 'Dismissed 1 question.', ids: [id] });
  }
  const asked = env.memo.questions.find((question) => question.id === id);
  await mark(env, action, [id], action === 'read' && asked ? { seen: seenOf([asked]) } : {});
}

/** A click on one of the list's buttons: `id` is the question it is on. */
export async function act(env: ActEnv, action: Act, id?: string) {
  const { context, memo, render } = env;
  const counted = COUNTED[action];
  if (counted) {
    context.count(counted);
  }
  if (action === 'show-dismissed') {
    memo.showDismissed = !memo.showDismissed;
    render();
    return;
  }
  if (action === 'undo') {
    return undoLast(env);
  }
  if (action === 'read-all') {
    return readAll(env);
  }
  if (action === 'clear') {
    return clearAll(env);
  }
  if (id === undefined || !MARK_FIELDS[action]) {
    return;
  }
  await markOne(env, action, id);
}

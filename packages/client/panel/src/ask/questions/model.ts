/*
 * What the list draws, worked out from the questions: each question's row, its answers' markup and the line for one still waiting,
 * and the counts that go to the dock's header.
 */
import { baseName, plural } from '@once-upon-a-diff/terms/text';
import { clockTime, shortDateTime } from '@once-upon-a-diff/terms/time';
import {
  askedOnStep,
  questionStepLabel,
  questionTotals,
  unreadAnswersOf,
  waitingText,
} from '../question-list.ts';
import type { AnswerRow, Model, QState, Row, WaitRow } from './state.ts';
import type { PanelContext } from '../../host/context.ts';
import type { Question } from '@once-upon-a-diff/contracts/types';

/** What the line under a question with no answer says: queued, or which session is on it, how long, and its last note. */
function waitRow(context: PanelContext, question: Question): WaitRow {
  const health = context.statusLight.current;
  const status = question.status;
  const quietAt = status?.note_at || status?.since;
  const line = waitingText(question, {
    listening: health ? !!health.listening : null,
    quietAt: quietAt ? clockTime(quietAt) : '',
  });
  return {
    state: line.state,
    text: line.text,
    note: line.note,
    since: (line.state === 'working' && status?.since) || null,
  };
}

function answerRows(context: PanelContext, question: Question): AnswerRow[] {
  // only the unread answers of a question that isn't held unread are watched for coming into view (data-aat)
  const watched = new Set(
    question.unread && !question.held ? unreadAnswersOf(question).map((answer) => answer.at) : [],
  );
  return (question.answers || []).map((answer) => ({
    at: answer.at,
    by: answer.by,
    watched: watched.has(answer.at),
    markup: String(
      context.refs.withRefs(answer.refs, () => context.markdown.markdown(answer.text)),
    ),
  }));
}

function metaOf(context: PanelContext, question: Question): string {
  const where = [
    questionStepLabel(question, context.steps()),
    question.file ? baseName(question.file) : '',
  ]
    .filter(Boolean)
    .join(', ');
  const answerCount = (question.answers || []).length;
  return [
    shortDateTime(question.at),
    where,
    question.channel === 'voice' ? 'By voice' : '',
    question.collapsed && answerCount ? plural(answerCount, 'answer') : '',
    question.unread ? 'New answer' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function classesOf(context: PanelContext, question: Question): string {
  return [
    'ou-qa',
    askedOnStep(question, context.state.n, context.steps()) && 'ou-qa-here',
    question.collapsed && 'ou-qa-collapsed',
    question.dismissed && 'ou-qa-dismissed',
    question.unread && 'ou-qa-new',
  ]
    .filter(Boolean)
    .join(' ');
}

function keepOf(question: Question): Row['keep'] {
  if (!(question.answers || []).length || question.dismissed) {
    return null;
  }
  return question.unread ? 'read' : 'unread';
}

function rowOf(context: PanelContext, question: Question): Row {
  const answerCount = (question.answers || []).length;
  const collapsed = !!question.collapsed;
  const open = !collapsed;
  return {
    question,
    classes: classesOf(context, question),
    meta: metaOf(context, question),
    collapsed,
    answers: open ? answerRows(context, question) : [],
    wait: open && !answerCount ? waitRow(context, question) : null,
    keep: keepOf(question),
  };
}

/** Works out what the list draws from the questions: the counts go to the dock's header. */
export function buildModel(context: PanelContext, memo: QState): Model {
  const totals = questionTotals(memo.questions);
  context.chatDock.setCounts({
    open: totals.open,
    waiting: totals.waiting,
    working: totals.working,
    unread: totals.unread,
  });
  context.refs.startAnswers();
  const shown = memo.showDismissed
    ? memo.questions
    : memo.questions.filter((question) => !question.dismissed);
  return {
    empty: !memo.questions.length && !memo.undo,
    tools: {
      unread: totals.unread > 0,
      open: totals.open > 0,
      dismissed: totals.dismissed,
      showDismissed: memo.showDismissed,
    },
    undo: memo.undo ? memo.undo.label : null,
    rows: shown.map((question) => rowOf(context, question)),
  };
}

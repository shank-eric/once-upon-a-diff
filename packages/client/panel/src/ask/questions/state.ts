/*
 * What the questions part keeps between draws, and the shapes the list is drawn from.
 */
import type { Question, QuestionMark } from '@once-upon-a-diff/contracts/types';

/** What the part keeps. */
export interface QState {
  questions: Question[];
  showDismissed: boolean;
  /** after a dismissal, until UNDO_MS passes or the next one */
  undo: { label: string; ids: string[] } | null;
  undoTimer: ReturnType<typeof setTimeout> | 0;
  model: Model | null;
  /** the Ask box's question is on its way */
  sending: boolean;
}

export const freshState = (): QState => ({
  questions: [],
  showDismissed: false,
  undo: null,
  undoTimer: 0,
  model: null,
  sending: false,
});

/** What a button in the list does: a mark on one question, or one of the list's own. */
export type Act = QuestionMark | 'show-dismissed' | 'undo' | 'read-all';

/** One answer, as the list draws it: its markup is made once, when the questions change. */
export interface AnswerRow {
  at: string;
  by: string | null | undefined;
  /** an unread answer of a question that isn't held unread: watched for coming into view (data-aat) */
  watched: boolean;
  markup: string;
}

/** The line under a question with no answer. */
export interface WaitRow {
  state: string;
  text: string;
  note: string | null | undefined;
  since: string | null;
}

/** One question, with what its row draws. */
export interface Row {
  question: Question;
  classes: string;
  meta: string;
  collapsed: boolean;
  answers: AnswerRow[];
  wait: WaitRow | null;
  /** 'read' or 'unread': the button that keeps the answer, or none */
  keep: 'read' | 'unread' | null;
}

/** The list as drawn: worked out in render() from the questions, the step and the undo line. */
export interface Model {
  empty: boolean;
  tools: { unread: boolean; open: boolean; dismissed: number; showDismissed: boolean };
  undo: string | null;
  rows: Row[];
}

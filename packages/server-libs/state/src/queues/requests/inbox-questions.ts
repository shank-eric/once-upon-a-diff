import type { ChapterRef } from '@once-upon-a-diff/contracts/types';
import type { InboxEntry } from '@once-upon-a-diff/contracts/files/schemas';

type QuestionEntry = Extract<InboxEntry, { type: 'question' }>;
type AnswerEntry = Extract<InboxEntry, { type: 'answer' }>;

export interface QuestionWithAnswers {
  id: string;
  at: string;
  story: string;
  step: number | null;
  chapter: string | null;
  chapter_key: string | null;
  file: string | null;
  text: string;
  channel: 'voice' | null;
  answers: { id: string; at: string; text: string; by: string | null; refs?: ChapterRef[] }[];
}

function questionOf(e: QuestionEntry): QuestionWithAnswers {
  return {
    id: e.id,
    at: e.at,
    story: e.story,
    step: e.step ?? null,
    chapter: e.chapter || null,
    chapter_key: e.chapter_key || null,
    file: e.file || null,
    text: e.text,
    channel: e.channel === 'voice' ? 'voice' : null,
    answers: [],
  };
}

function answerOf(answer: AnswerEntry): QuestionWithAnswers['answers'][number] {
  return {
    id: answer.id,
    at: answer.at,
    text: answer.text,
    by: answer.by || null,
    ...(answer.refs?.length ? { refs: answer.refs } : {}),
  };
}

export function foldQuestions(entries: InboxEntry[], story?: string | null): QuestionWithAnswers[] {
  const byId = new Map<string, QuestionWithAnswers>();
  const answers: AnswerEntry[] = [];
  for (const e of entries) {
    if (e.type === 'question' && (!story || e.story === story)) {
      byId.set(e.id, questionOf(e));
    } else if (e.type === 'answer') {
      answers.push(e);
    }
  }
  for (const answer of answers) {
    byId.get(answer.question)?.answers.push(answerOf(answer));
  }
  return [...byId.values()];
}

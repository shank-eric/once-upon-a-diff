import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import type { QuestionWithAnswers as Question } from '@once-upon-a-diff/state/queues/requests/inbox';
import {
  noteAsking,
  readHanded,
  readQaMarks,
} from '@once-upon-a-diff/state/queues/requests/conversation';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { chapterKeyAt, readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { out } from '../output.ts';
import { given } from '../options.ts';
import { storyIdOf } from './inbox-story-id.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts } from '../types.ts';

function stepOf(opts: CliOpts): number | null {
  const step = typeof opts.step === 'string' ? Number(opts.step) : NaN;
  return Number.isInteger(step) && step >= 0 ? step : null;
}

/**
 * `once-upon ask --story ID --text T [--voice] [--step N]`: files a question on a story as the panel's Ask box does, so
 * it shows in the panel and routes like one (to the story's agent through its relay, else a listener). The voice session
 * runs it for a question the reviewer said aloud.
 */
export function ask(home: string, cfg: Config, opts: CliOpts) {
  const text = typeof opts.text === 'string' ? opts.text.trim() : '';
  if (!opts.story || opts.story === true || !text) {
    throw new Error('usage: once-upon ask --story ID --text "<question>" [--voice] [--step N]');
  }
  const id = storyIdOf(home, String(opts.story));
  const dir = new StoryStore({ home }).dirOf(id);
  if (!dir) {
    throw new Error(`no story ${id}: once-upon list shows them`);
  }
  const meta = readMeta(dir);
  const step = stepOf(opts);
  // the chapter's key, so the question stays on it when an update puts a chapter first; none for the Overview or an unreadable story
  const chapterKey = step ? chapterKeyAt(dir, step) : null;
  const added = new Inbox(home).append({
    type: 'question',
    id: newId('q'),
    story: id,
    kind: meta.kind,
    title: meta.title,
    repo: storyRepo(meta),
    step,
    chapter: null,
    ...(chapterKey ? { chapter_key: chapterKey } : {}),
    file: null,
    text: text.slice(0, 8000),
    ...(opts.voice ? { channel: 'voice' as const } : {}),
  });
  out(added.id);
}

function closedReason(home: string, question: Question): string | null {
  if (question.answers.length) {
    return `${question.id} is already answered: stop, someone else has it`;
  }
  if (readQaMarks(home, question.story).dismissed[question.id]) {
    return `${question.id} was dismissed: stop, the reviewer dropped it`;
  }
  return null;
}

/** A session working on a question says what it is up to, and the panel shows it under the question. */
export function asking(home: string, cfg: Config, opts: CliOpts) {
  const note = opts.note;
  if (!opts.question || opts.question === true || !note || note === true) {
    throw new Error('usage: once-upon asking --question ID --note "<few words>" [--consumer NAME]');
  }
  const question = new Inbox(home).questions().find((entry) => entry.id === opts.question);
  if (!question) {
    throw new Error(`no question ${opts.question}`);
  }
  const closed = closedReason(home, question);
  if (closed) {
    return out(closed);
  }
  const session = given(opts.consumer);
  noteAsking(
    home,
    question.id,
    String(note),
    session || readHanded(home)[question.id]?.consumer || null,
  );
  return out(`${question.id}: ${String(note).trim()}`);
}

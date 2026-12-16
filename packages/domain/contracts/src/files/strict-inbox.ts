import {
  array,
  boolean,
  literal,
  looseObject,
  number,
  picklist,
  unknown,
  variant,
  type GenericSchema,
} from 'valibot';
import { problemsOf, maybe, time, story, text, filled } from './strict-kit.ts';

const entry = <T extends string, E extends Record<string, GenericSchema>>(type: T, fields: E) =>
  looseObject({
    type: literal(type),
    id: filled,
    at: time,
    kind: maybe(text),
    title: maybe(text),
    // a repo is a story's own, never typed: it is not checked for its shape
    repo: maybe(text),
    story: maybe(story),
    ...fields,
  });

const StrictInboxEntry = variant('type', [
  entry('question', {
    story,
    step: maybe(number()),
    chapter: maybe(text),
    file: maybe(text),
    text: filled,
    url: maybe(text),
    channel: maybe(literal('voice')),
  }),
  entry('answer', {
    question: filled,
    text,
    by: maybe(text),
    refs: maybe(array(looseObject({}))),
  }),
  entry('note', {
    action: picklist(['added', 'updated', 'deleted']),
    from_draft: maybe(boolean()),
    note: looseObject({}),
  }),
  entry('fix', {
    action: picklist(['sent', 'fixed', 'failed']),
    request: filled,
    notes: maybe(array(text)),
    to: maybe(text),
    sha: maybe(text),
    by: maybe(text),
  }),
  entry('read', {
    chapter: filled,
    step: maybe(number()),
    head_sha: maybe(text),
    story_head: maybe(text),
    reason: maybe(text),
  }),
  entry('approved', {
    story,
    branch: maybe(text),
    checkout: maybe(text),
    base: maybe(text),
    head_sha: filled,
    via: maybe(text),
  }),
  entry('review_comment', {
    chapter: maybe(number()),
    path: filled,
    line: number(),
    url: maybe(text),
    started: maybe(boolean()),
  }),
  entry('comment', { chapter: number(), comment: unknown() }),
]);

/** The problems with an inbox.jsonl entry a writer is about to append (with its id and time). */
export const strictInboxEntry = (value: unknown): string[] => problemsOf(StrictInboxEntry, value);

import path from 'node:path';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import { CARD_SOURCES } from '@once-upon-a-diff/contracts/files/schemas';
import { RUN_NAME_MAX, SESSION_RE, STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { BACKLOG_NOTE_MAX } from '@once-upon-a-diff/terms/text';
import type { BacklogItem, CardSource } from '../types.ts';
import type { EditInput } from '../inputs.ts';

export const TITLE_MAX = 200;
export const NOTE_MAX = BACKLOG_NOTE_MAX; // long enough for a plan or a repro: the CLI takes one from a file or stdin
export const BY_MAX = RUN_NAME_MAX;

export const byName = (who?: string | null): string => clean(who, 'the name', BY_MAX) || 'cli';

export function findItem(items: BacklogItem[], id: string): BacklogItem {
  const item = items.find((one) => one.id === id);
  if (!item) {
    throw new Error(`no backlog item ${id}`);
  }
  return item;
}

export const cardSource = (value: string): CardSource => {
  if (!(CARD_SOURCES as readonly string[]).includes(value)) {
    throw new Error(`the source must be one of ${CARD_SOURCES.join(', ')}`);
  }
  return value as CardSource;
};

/** An ISO time that is not in the future, as written. */
export function pastTime(value: string): string {
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) || !Number.isFinite(time)) {
    throw new Error('the time must be an ISO date (2026-11-18T12:00:00.000Z)');
  }
  if (time > Date.now()) {
    throw new Error('the time cannot be in the future');
  }
  return new Date(time).toISOString();
}

/** The checked worktree, PR, story and session of an add or a link: only the ones given (a null or empty one is left out). */
export function cardFacts(input: {
  worktree?: string | null;
  pr?: number | null;
  story?: string | null;
  session?: string | null;
}): { worktree?: string; pr?: number; story?: string; session?: string } {
  const worktree = clean(input.worktree, 'the worktree', 500);
  if (worktree && !path.isAbsolute(worktree)) {
    throw new Error('the worktree must be an absolute path');
  }
  const pr = count(input.pr, 'the PR number');
  const story = optional(input.story, 'the story', STORY_ID_RE);
  const session = optional(input.session, 'the session', SESSION_RE);
  return {
    ...(worktree ? { worktree } : {}),
    ...(pr ? { pr } : {}),
    ...(story ? { story } : {}),
    ...(session ? { session } : {}),
  };
}

/** What an edit changes: only the fields that differ from the card now, checked. */
export function editChanges(item: BacklogItem, input: EditInput): Record<string, string> {
  return {
    ...titleChange(item, input),
    ...noteChange(item, input),
    ...repoChange(item, input),
    ...storyChange(item, input),
  };
}

function titleChange(item: BacklogItem, input: EditInput): { title?: string } {
  if (input.title === undefined) {
    return {};
  }
  const title = clean(input.title, 'the title', TITLE_MAX);
  if (!title) {
    throw new Error('a title is needed');
  }
  return title === item.title ? {} : { title };
}

function noteChange(item: BacklogItem, input: EditInput): { note?: string } {
  if (input.note === undefined) {
    return {};
  }
  const note = clean(input.note, 'the note', NOTE_MAX, true);
  return note === (item.note ?? '') ? {} : { note };
}

function repoChange(item: BacklogItem, input: EditInput): { repo?: string } {
  if (input.repo === undefined) {
    return {};
  }
  const repo = optional(input.repo, 'the repo', REPO_RE) ?? '';
  return repo === (item.repo ?? '') ? {} : { repo };
}

function storyChange(item: BacklogItem, input: EditInput): { story?: string } {
  if (input.story === undefined) {
    return {};
  }
  const story = optional(input.story, 'the story', STORY_ID_RE) ?? '';
  return story === (item.story ?? '') ? {} : { story };
}

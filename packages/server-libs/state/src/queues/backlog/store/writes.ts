import { BACKLOG_ID_RE, CARD_BRANCH_RE } from '@once-upon-a-diff/terms/patterns';
import { SHA_RE } from '@once-upon-a-diff/terms/text';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { clean, optional } from '@once-upon-a-diff/foundation/input';
import { displayStateOf, isClosed, isDropped, isLanded, isListed } from '../cards/state.ts';
import { pastIso } from '../fold/index.ts';
import { NOTE_MAX, TITLE_MAX, byName, cardFacts, cardSource, editChanges } from './checks.ts';
import type { BacklogItem } from '../types.ts';
import type { AddInput, DoneInput, EditInput, LinkInput } from '../inputs.ts';

export type CardEvent = Record<string, unknown>;

export function addEvent(input: AddInput, items: BacklogItem[]): CardEvent & { id: string } {
  const title = clean(input.title, 'the title', TITLE_MAX);
  if (!title) {
    throw new Error('a title is needed');
  }
  const id = optional(input.id, 'the id', BACKLOG_ID_RE) ?? newId('bl');
  if (input.id && items.some((one) => one.id === id)) {
    throw new Error(`${id} is already a card`);
  }
  return {
    op: 'add',
    id,
    title,
    note: clean(input.note, 'the note', NOTE_MAX, true) || null,
    repo: optional(input.repo, 'the repo', REPO_RE),
    branch: optional(input.branch, 'the branch', CARD_BRANCH_RE),
    by: byName(input.by),
    ...cardFacts(input),
    ...(input.source && input.source !== 'backlog' ? { source: cardSource(input.source) } : {}),
  };
}

export function linkEvent(item: BacklogItem, input: LinkInput): CardEvent | null {
  if (isClosed(item)) {
    return null;
  }
  const facts = cardFacts(input);
  const given = {
    repo: optional(input.repo, 'the repo', REPO_RE),
    branch: optional(input.branch, 'the branch', CARD_BRANCH_RE),
    worktree: facts.worktree,
    pr: facts.pr,
    story: facts.story,
    session: facts.session,
  };
  // only what is given and differs from what the card has
  const changes: Record<string, unknown> = Object.fromEntries(
    Object.entries(given).filter(
      ([key, value]) => value && value !== item[key as keyof typeof given],
    ),
  );
  if (input.source === 'backlog' && !isListed(item)) {
    changes.source = 'backlog';
  }
  if (input.mergeNoticedAt && !item.merge_noticed_at) {
    changes.merge_noticed_at = input.mergeNoticedAt;
  }
  return Object.keys(changes).length
    ? { op: 'link', id: item.id, ...changes, by: byName(input.by) }
    : null;
}

export function editEvent(
  item: BacklogItem,
  input: EditInput,
  who?: string | null,
): CardEvent | null {
  const storyOnly =
    input.title === undefined && input.note === undefined && input.repo === undefined;
  const editable = item.state === 'open' || (item.state === 'started' && storyOnly);
  if (!editable || isLanded(item)) {
    throw new Error(`${item.id} is ${displayStateOf(item)}, only an open card can be edited`);
  }
  const changes = editChanges(item, input);
  return Object.keys(changes).length
    ? { op: 'edit', id: item.id, ...changes, by: byName(who) }
    : null;
}

export function doneEvent(item: BacklogItem, input: DoneInput): CardEvent {
  if (isDropped(item)) {
    throw new Error(`${item.id} is dropped, only a started or open item can be done`);
  }
  const mergedAt = pastIso(input.mergedAt);
  return {
    op: 'done',
    id: item.id,
    sha: optional(input.sha, 'the sha', SHA_RE),
    ...(mergedAt ? { merged_at: mergedAt } : {}),
    ...(input.outcome?.trim() ? { outcome: clean(input.outcome, 'the outcome') } : {}),
    by: byName(input.by),
  };
}

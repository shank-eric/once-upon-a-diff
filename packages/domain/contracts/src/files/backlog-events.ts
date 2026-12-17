/*
 * backlog.jsonl's event format (ADR-29 widened it): what each event carries, as a reader takes it. Lenient on read like every file
 * schema here (schemas.ts says why); strict.ts is what a writer may give. What each event means is state/src/queues/backlog/index.ts.
 */
import {
  boolean,
  literal,
  looseObject,
  number,
  picklist,
  pipe,
  regex,
  string,
  variant,
} from 'valibot';
import { AGENT_NAME_RE, BACKLOG_ID_RE, SESSION_RE, SID_RE } from '@once-upon-a-diff/terms/patterns';
import { lenient, reader } from './readers.ts';

const id = pipe(string(), regex(BACKLOG_ID_RE));
/** What made a card (ADR-29): a backlog add, or the first fact that learned of the work. Only `backlog` cards are listed in the Backlog column. */
export const CARD_SOURCES = ['backlog', 'agent', 'session', 'pr', 'story'] as const;
/** What every event has: who (`cli` when absent) and when (stamped by the writer). */
const stamped = { id, at: lenient(string()), by: lenient(string()) };

/**
 *   {op:'add',   id, title, note, repo, branch, source?, worktree?, pr?, story?, session?, by, at}   `source` is what made the card (ADR-29); no source reads as `backlog`
 *   {op:'start', id, branch, repo, by, at}     work began on that branch
 *   {op:'attach', id, repo, branch, by, at}   the card's recorded link to its work (ADR-25): the one join the board reads, never inferred
 *   {op:'assign', id, session, branch, by, at} an Assign typed the item into a session
 *   {op:'link',  id, repo?, branch?, worktree?, pr?, story?, session?, source?, merge_noticed_at?, by, at}   a fact learned about the card, written once (ADR-29); `source` only as `backlog` (adopt)
 *   {op:'done',  id, sha?, merged_at?, by, at} the work landed (`merged_at`: when its PR merged, when GitHub said so)
 *   {op:'drop' | 'reopen', id, by, at}   a drop may carry `closed_at`: when GitHub closed the card's PR unmerged, which is its `dropped_at`
 *   {op:'undrop', id, by, at}   a dropped card is as it was before its latest drop (`card settle --undo`)
 *   {op:'unlink', id, worktree, by, at}   the card no longer stores that worktree (Clean up removed the folder); a card storing another is left
 *   {op:'move',  id, before | edge, by, at}    `before` is another item's id; `edge` is 'top' or 'bottom'
 *   {op:'edit',  id, title?, note?, repo?, story?, by, at}
 *   {op:'claim', id, agent, sid?, session?, worktree?, by, at}   retired (ADR-29): nothing writes it, an old row is read for its `worktree`
 *                                              (the card's checkout until a `link` says another) and ends someday
 *   {op:'hold', id, on, reason?, by, at}   on hold: the card is paused (out of the board's columns, its work still counts); `reason` says why
 *   {op:'someday' | 'skip_critic' | 'research', id, on, by, at}
 *   {op:'after', id, other?, by, at}   the card waits for another card to land (no `other` clears it)
 * What each means, and how they fold into items, is state/src/queues/backlog/index.ts.
 */
const BacklogEventSchema = variant('op', [
  looseObject({
    op: literal('add'),
    ...stamped,
    title: string(),
    note: lenient(string()),
    repo: lenient(string()),
    branch: lenient(string()),
    source: lenient(picklist(CARD_SOURCES)),
    worktree: lenient(string()),
    pr: lenient(number()),
    story: lenient(string()),
    session: lenient(string()),
  }),
  looseObject({ op: literal('start'), ...stamped, branch: string(), repo: lenient(string()) }),
  looseObject({ op: literal('attach'), ...stamped, repo: string(), branch: string() }),
  looseObject({
    op: literal('link'),
    ...stamped,
    repo: lenient(string()),
    branch: lenient(string()),
    worktree: lenient(string()),
    pr: lenient(number()),
    story: lenient(string()),
    session: lenient(string()),
    source: lenient(literal('backlog')),
    merge_noticed_at: lenient(string()),
  }),
  looseObject({
    op: literal('assign'),
    ...stamped,
    session: pipe(string(), regex(SESSION_RE)),
    branch: lenient(string()),
  }),
  looseObject({
    op: literal('done'),
    ...stamped,
    sha: lenient(string()),
    merged_at: lenient(string()),
    outcome: lenient(string()),
  }),
  looseObject({
    op: literal('claim'),
    ...stamped,
    agent: pipe(string(), regex(AGENT_NAME_RE)),
    sid: lenient(pipe(string(), regex(SID_RE))),
    session: lenient(pipe(string(), regex(SESSION_RE))),
    worktree: lenient(string()),
  }),
  looseObject({
    op: literal('hold'),
    ...stamped,
    on: lenient(boolean()),
    reason: lenient(string()),
  }),
  looseObject({ op: literal('someday'), ...stamped, on: lenient(boolean()) }),
  looseObject({ op: literal('skip_critic'), ...stamped, on: lenient(boolean()) }),
  looseObject({ op: literal('research'), ...stamped, on: lenient(boolean()) }),
  looseObject({ op: literal('after'), ...stamped, other: lenient(string()) }),
  looseObject({ op: literal('drop'), ...stamped, closed_at: lenient(string()) }),
  looseObject({ op: literal('reopen'), ...stamped }),
  looseObject({ op: literal('undrop'), ...stamped }),
  looseObject({ op: literal('unlink'), ...stamped, worktree: lenient(string()) }),
  looseObject({
    op: literal('move'),
    ...stamped,
    before: lenient(string()),
    edge: lenient(picklist(['top', 'bottom'])),
  }),
  looseObject({
    op: literal('edit'),
    ...stamped,
    title: lenient(string()),
    note: lenient(string()),
    repo: lenient(string()),
    story: lenient(string()),
  }),
]);
export const readBacklogEvent = reader(BacklogEventSchema);

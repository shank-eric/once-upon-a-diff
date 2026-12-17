/* backlog.jsonl's event format, lenient on read; strict.ts is what a writer may give. */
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

/** Shapes: ADR-26 (Event shapes). Meaning: ADR-29 (How the backlog events fold). */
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

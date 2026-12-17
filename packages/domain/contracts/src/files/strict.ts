/*
 * The strict check a writer makes on what it is about to put in a shared file (the formats are schemas.ts). schemas.ts is what
 * a reader takes: lenient, a wrong-typed optional field reads as absent. This is what a writer may give: no `fallback`, so a
 * wrong-typed field is a problem, and the key patterns the writers already enforce on their inputs (a card id, a run id, an
 * `owner/name`, a branch, a sha, a story id) are written once more here, so a writer that builds a line wrongly is caught
 * rather than writing a line the readers then skip or misread.
 *
 * A strict check never reads a file and is never run on a read: it is for lines and records a writer is about to write. It
 * is only as strict as the writers already are on their inputs, so it refuses nothing a live flow can produce (the plan's
 * census, notes/research/2026-11-06-ou-write-checks-plan.md). A field it doesn't list is not checked (`looseObject`).
 * Each function returns the problems, empty when the value may be written.
 */
import {
  boolean,
  check,
  integer,
  literal,
  looseObject,
  minValue,
  number,
  picklist,
  pipe,
  regex,
  string,
  union,
  variant,
} from 'valibot';
import { AGENT_NAME_RE, SID_RE, SESSION_RE } from '@once-upon-a-diff/terms/patterns';
import { RUN_ID_RE, agentId } from '@once-upon-a-diff/terms/ids';
import {
  problemsOf,
  maybe,
  matches,
  time,
  repo,
  card,
  branch,
  sha,
  story,
  text,
  absolute,
  filled,
} from './strict-kit.ts';
import { AGENT_KINDS, CARD_SOURCES } from './schemas.ts';
import { END_STATES, OPEN_STATES } from './agent-states.ts';

// ---- agents.jsonl ----

const agentCommon = {
  v: maybe(number()),
  id: matches(/^[0-9a-f]{8}:[\w.-]{1,100}$/, 'sid8:name'),
  sid8: matches(SID_RE, 'a session id (8 hex)'),
  name: matches(AGENT_NAME_RE, 'an agent name'),
  at: time,
  by: maybe(text),
  session: maybe(text),
  // a start mints its run (checked below); a state, beat or finish copies the open run's, whatever form an older writer gave it
  run: maybe(text),
  standing: maybe(boolean()),
  task: maybe(text),
  model: maybe(text),
  effort: maybe(text),
  repo: maybe(repo),
  branch: maybe(branch),
  tip: maybe(text),
  pr: maybe(number()),
  cwd: maybe(text),
  card: maybe(card),
  notes: maybe(text),
  slots: maybe(number()),
  outcome: maybe(text),
  findings: maybe(number()),
  result: maybe(
    looseObject({
      commit: maybe(sha),
      pr: maybe(number()),
      branch: maybe(branch),
      card: maybe(card),
    }),
  ),
};

const StrictAgentEvent = pipe(
  variant('op', [
    looseObject({
      ...agentCommon,
      op: literal('start'),
      run: matches(RUN_ID_RE, 'a run id (r_ and 10 hex)'),
      kind: picklist(AGENT_KINDS),
      task: filled,
    }),
    looseObject({ ...agentCommon, op: literal('state'), state: picklist(OPEN_STATES) }),
    looseObject({
      ...agentCommon,
      op: literal('beat'),
      n: number(),
      of: number(),
      step: text,
      note: maybe(text),
    }),
    looseObject({ ...agentCommon, op: literal('branch'), branch }),
    looseObject({
      ...agentCommon,
      op: literal('card'),
      run: matches(RUN_ID_RE, 'a run id (r_ and 10 hex)'),
      card,
    }),
    looseObject({
      ...agentCommon,
      op: literal('ack'),
      run: matches(RUN_ID_RE, 'a run id (r_ and 10 hex)'),
    }),
    looseObject({
      ...agentCommon,
      op: literal('left'),
      run: matches(RUN_ID_RE, 'a run id (r_ and 10 hex)'),
    }),
    looseObject({ ...agentCommon, op: literal('finish'), state: picklist(END_STATES) }),
  ]),
  check((event) => event.id === agentId(event.sid8, event.name), 'id is not sid8:name'),
);

/** The problems with an agents.jsonl event a writer is about to append (the line as written, with its `v`). */
export const strictAgentEvent = (value: unknown): string[] => problemsOf(StrictAgentEvent, value);

// ---- backlog.jsonl ----

const stamped = { id: card, at: time, by: filled };
const StrictBacklogEvent = variant('op', [
  looseObject({
    op: literal('add'),
    ...stamped,
    title: filled,
    note: maybe(text),
    repo: maybe(repo),
    branch: maybe(branch),
    source: maybe(picklist(CARD_SOURCES)),
    worktree: maybe(absolute),
    pr: maybe(pipe(number(), integer(), minValue(1))),
    story: maybe(story),
    session: maybe(matches(SESSION_RE, 'a session id')),
  }),
  looseObject({ op: literal('start'), ...stamped, branch, repo: maybe(repo) }),
  looseObject({ op: literal('attach'), ...stamped, branch, repo }),
  looseObject({
    op: literal('link'),
    ...stamped,
    repo: maybe(repo),
    branch: maybe(branch),
    worktree: maybe(absolute),
    pr: maybe(pipe(number(), integer(), minValue(1))),
    story: maybe(story),
    session: maybe(matches(SESSION_RE, 'a session id')),
    source: maybe(literal('backlog')),
    merge_noticed_at: maybe(time),
  }),
  looseObject({
    op: literal('assign'),
    ...stamped,
    session: matches(SESSION_RE, 'a session id'),
    branch: maybe(branch),
  }),
  looseObject({
    op: literal('done'),
    ...stamped,
    sha: maybe(sha),
    merged_at: maybe(time),
    outcome: maybe(text),
  }),
  looseObject({
    op: literal('claim'),
    ...stamped,
    agent: matches(AGENT_NAME_RE, 'an agent name'),
    sid: maybe(matches(SID_RE, 'a session id (8 hex)')),
    session: maybe(matches(SESSION_RE, 'a session id')),
    worktree: maybe(text),
  }),
  looseObject({ op: literal('hold'), ...stamped, on: boolean(), reason: maybe(text) }),
  looseObject({ op: literal('someday'), ...stamped, on: boolean() }),
  looseObject({ op: literal('skip_critic'), ...stamped, on: boolean() }),
  looseObject({ op: literal('research'), ...stamped, on: boolean() }),
  looseObject({ op: literal('after'), ...stamped, other: maybe(card) }),
  looseObject({ op: literal('drop'), ...stamped, closed_at: maybe(time) }),
  looseObject({ op: literal('reopen'), ...stamped }),
  looseObject({ op: literal('undrop'), ...stamped }),
  looseObject({ op: literal('unlink'), ...stamped, worktree: text }),
  looseObject({
    op: literal('move'),
    ...stamped,
    before: maybe(card),
    edge: maybe(picklist(['top', 'bottom'])),
  }),
  looseObject({
    op: literal('edit'),
    ...stamped,
    title: maybe(filled),
    note: maybe(text),
    // an empty repo clears it
    repo: maybe(pipe(string(), regex(/^$|^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/))),
    // an empty story clears it
    story: maybe(union([literal(''), story])),
  }),
]);

/** The problems with a backlog.jsonl event a writer is about to append (with the `at` it will be stamped with). */
export const strictBacklogEvent = (value: unknown): string[] =>
  problemsOf(StrictBacklogEvent, value);

export { strictInboxEntry } from './strict-inbox.ts';
export { strictBuild, strictFixRequest } from './strict-requests.ts';

/* Lenient on read (ADR-26); strict.ts is what a writer may give. */
import {
  array,
  boolean,
  check,
  custom,
  literal,
  looseObject,
  number,
  picklist,
  pipe,
  string,
  variant,
  type GenericSchema,
  type InferOutput,
} from 'valibot';
import type { ChapterRef, LocalNote } from '../story/types.ts';
import { AGENT_KINDS, AGENT_ROLES, KIND_ALIASES } from './agent-kinds.ts';

import { type Listed } from './schema-helpers.ts';
import { lenient, reader } from './readers.ts';

const isObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isoTime = pipe(
  string(),
  check((text) => !Number.isNaN(Date.parse(text))),
);

// ---- agents.jsonl: the registry's events (state/src/records/agents) ----

export { AGENT_KINDS, KIND_ALIASES } from './agent-kinds.ts';
export type { AgentKind, AgentRole } from './agent-kinds.ts';

const AgentResultSchema = looseObject({
  commit: lenient(string()),
  pr: lenient(number()),
  branch: lenient(string()),
  card: lenient(string()),
});
/** What a finished run made: each part optional. */
export type AgentResult = Listed<InferOutput<typeof AgentResultSchema>>;

/** events: ADR-26 (Event shapes) */
const AgentEventSchema = looseObject({
  op: picklist(['start', 'state', 'beat', 'branch', 'card', 'ack', 'left', 'finish']),
  v: lenient(number()),
  id: string(),
  sid8: string(),
  name: string(),
  at: isoTime,
  session: lenient(string()),
  /** start, state and beat: the pid of the Claude process the run was started under (a beat carries the process it comes from, so a resumed session's new process replaces the old one), which outlives the session's `/clear`s; a run with none is judged by its session id alone */
  claudePid: lenient(number()),
  by: lenient(string()),
  run: lenient(string()),
  kind: lenient(
    picklist([...AGENT_KINDS, ...(Object.keys(KIND_ALIASES) as (keyof typeof KIND_ALIASES)[])]),
  ),
  /** start only: what the run does on its card (`--role`), when it said; an old row has none */
  role: lenient(picklist(AGENT_ROLES)),
  /** a long-lived agent reached by SendMessage, never finished between requests: the board's Helpers row, no card */
  standing: lenient(boolean()),
  /** start only: a fixer run that fixes a failed deploy (`--deploy-fix`): its code-changing amend keeps the card's approval */
  deploy_fix: lenient(boolean()),
  /** start only: a fixer run that resolves a conflict with another approved branch (`--conflict-fix`): its delta keeps the card's approval */
  conflict_fix: lenient(boolean()),
  /** start only: a fixer run that only replays the commits onto a new base (`--rebase`): it keeps the card's approval while the patches stay the same */
  rebase: lenient(boolean()),
  task: lenient(string()),
  model: lenient(string()),
  effort: lenient(string()),
  repo: lenient(string()),
  branch: lenient(string()),
  /** start only: the registered branch's tip then, or null */
  tip: lenient(string()),
  pr: lenient(number()),
  cwd: lenient(string()),
  card: lenient(string()),
  /** start only: the name of the earlier run of the same session this one retries (`--replaces`); once this run finishes done, the board hides that run if it failed */
  replaces: lenient(string()),
  notes: lenient(string()),
  /** an editor's build slots */
  slots: lenient(number()),
  state: lenient(string()),
  outcome: lenient(string()),
  findings: lenient(number()),
  result: lenient(AgentResultSchema),
  uncommitted: lenient(boolean()),
  n: lenient(number()),
  of: lenient(number()),
  step: lenient(string()),
  note: lenient(string()),
});
export type AgentEvent = Listed<InferOutput<typeof AgentEventSchema>>;
export const readAgentEvent = reader(AgentEventSchema);

// ---- backlog.jsonl: the Backlog column's events (state/src/queues/backlog); the schema is backlog-events.ts ----

export { CARD_SOURCES, readBacklogEvent } from './backlog-events.ts';

// ---- inbox.jsonl: questions, answers, notes and the like (state/src/queues/requests/inbox.ts) ----

const inboxEntry = <T extends string, E extends Record<string, GenericSchema>>(
  type: T,
  fields: E,
) =>
  looseObject({
    type: literal(type),
    id: string(),
    at: string(),
    kind: lenient(string()),
    title: lenient(string()),
    repo: lenient(string()),
    ...fields,
  });
const objectOf = <T>() => custom<T>(isObject);

/** types: ADR-26 (Event shapes) */
const InboxEntrySchema = variant('type', [
  inboxEntry('question', {
    story: string(),
    step: lenient(number()),
    chapter: lenient(string()),
    chapter_key: lenient(string()),
    file: lenient(string()),
    text: string(),
    url: lenient(string()),
    /** asked by voice (`once-upon ask --voice`) rather than typed in the panel's Ask box */
    channel: lenient(literal('voice')),
  }),
  inboxEntry('answer', {
    story: lenient(string()),
    question: string(),
    text: string(),
    by: lenient(string()),
    /** the places the text links to (`[text](ref:<id>)`) */
    refs: lenient(array(objectOf<ChapterRef>())),
  }),
  inboxEntry('note', {
    story: lenient(string()),
    action: picklist(['added', 'updated', 'deleted']),
    from_draft: lenient(boolean()),
    note: objectOf<LocalNote>(),
  }),
  inboxEntry('fix', {
    story: lenient(string()),
    action: picklist(['sent', 'fixed', 'failed']),
    request: string(),
    notes: lenient(array(string())),
    to: lenient(string()),
    sha: lenient(string()),
    by: lenient(string()),
  }),
  inboxEntry('read', {
    story: lenient(string()),
    chapter: string(),
    step: lenient(number()),
    title: lenient(string()),
    head_sha: lenient(string()),
    story_head: lenient(string()),
    reason: lenient(string()),
  }),
  inboxEntry('approved', {
    story: string(),
    branch: lenient(string()),
    checkout: lenient(string()),
    base: lenient(string()),
    head_sha: string(),
    via: lenient(string()),
  }),
  inboxEntry('review_comment', {
    story: lenient(string()),
    chapter: lenient(number()),
    path: string(),
    line: number(),
    url: lenient(string()),
    started: lenient(boolean()),
  }),
  inboxEntry('comment', {
    story: lenient(string()),
    chapter: number(),
    comment: custom<unknown>(() => true),
  }),
]);
export type InboxEntry = Listed<InferOutput<typeof InboxEntrySchema>>;
export const readInboxEntry = reader(InboxEntrySchema);

export * from './request-schemas.ts';

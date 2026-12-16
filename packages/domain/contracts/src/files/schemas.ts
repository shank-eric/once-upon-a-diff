/*
 * The formats of the files the CLI and the bridge share under ~/.once-upon: agents.jsonl, backlog.jsonl and inbox.jsonl (an
 * event or an entry a line, appended) and builds.json and fixes.json (a record by key, rewritten whole under a lock). They
 * are written by one process and read by another, so this is their contract, and the one place their shape is written: core's
 * stores read and write through it, and neither app has a copy. Server side only: it imports valibot, so the bridge never
 * serves this file to a page.
 *
 * A file outlives the code that wrote it, so each schema accepts what older code wrote and later code may add:
 *   - an object keeps the fields it doesn't list (a `looseObject`); and RequestQueue, which rewrites builds.json and
 *     fixes.json whole, writes a record back as it was on disk with only the fields a write changed, so a field the schema
 *     doesn't list or doesn't accept (a newer writer's kind, one bad note) survives a write
 *   - only what a reader can't do without is required (the id, the op or type, the time); every other field is `lenient`:
 *     absent, null or of the wrong type reads as absent (null stays null), which is what the readers did with such a field
 *   - an event or entry that fails (an unknown op or type, a missing id) is skipped by the readers, as a line that isn't
 *     JSON always was. The three logs are never rewritten, so skipping loses nothing; a whole record of the two queues that
 *     fails is carried through a write untouched.
 * The readers below return the value or null, so core needs no valibot of its own. story-kinds.json's format is in story-kinds.ts.
 */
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

/**
 *   {op:'start',  v, id, sid8, session, claudePid, name, at, by, run, kind, role, standing, deploy_fix, conflict_fix, rebase, task, model, effort, repo, branch, tip, pr, cwd, card, replaces, notes, slots}
 *   {op:'state',  ..., state: running|waiting|review|plan|fixing, outcome, findings, notes, result: {commit, branch} on a waiting hand-back}
 *   {op:'beat',   ..., n, of, step, note}                 also the heartbeat: it counts as the agent's last sign of life
 *   {op:'branch', ..., run, branch}                       the open run's branch moved (a rename): `backlog branch` writes it with the card's
 *   {op:'card',   ..., run, card}                         a run, open or over, moved to another card (`backlog drop --into`)
 *   {op:'left',   ..., run}                              a done critic's findings were left for the reader as 'Agent review:' comments (`agent left`): row 4 stops holding the card
 *   {op:'ack',    ..., run}                               a failed run, open or over, was acknowledged (`agent ack`): the board stops counting it as failed
 *   {op:'finish', ..., state: done|failed|stopped, outcome, result: {commit, pr, branch, card}, uncommitted (a done author with no commit whose worktree had changes: read once at the finish), findings, notes}
 * A finish with `by` `auto-finish` (the SubagentStop hook, `agent auto-finish`) is replaced by the next finish of the run: the agent's own.
 * `id` is `<sid8>:<name>`. An old row may carry a `lane` tag: nothing reads it, and the row loads with it. `kind` is as stored: an old line may still say `builder` or `reviewer`, and a kind nobody knows reads as none.
 */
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

/**
 * One line of inbox.jsonl: `type`, `id`, `at` and, for a story's, `story`. A type nobody reads (the `position`,
 * `build_request` and `build_done` lines older versions logged) is skipped, as the readers always ignored it. A `read`
 * is still taken (`wait --type read`, and the lines already in a file) but nothing writes one: a chapter read is in state/<key>/read.json.
 *   question       asked in the panel's Ask box or by voice
 *   answer         `once-upon answer`, to a question
 *   note           a fix-before-push note added, updated or deleted
 *   fix            a fix request sent, fixed or failed (the requests themselves are in fixes.json)
 *   read           a chapter read
 *   approved       Approve was clicked on a local story's page (or `once-upon approve` ran), or its branch was pushed (`via: 'push'`)
 *   review_comment a comment posted to GitHub
 *   comment        a drafted comment
 */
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

import {
  array,
  boolean,
  fallback,
  looseObject,
  nullable,
  number,
  optional,
  picklist,
  pipe,
  string,
  transform,
  unknown,
  type InferOutput,
} from 'valibot';
import { absent, type Listed } from './schema-helpers.ts';
import { lenient, reader } from './readers.ts';

// ---- builds.json and fixes.json: request records by key (state/src/queues/requests) ----

/** What every queued request has. */
const queued = {
  id: string(),
  requested_at: string(),
  claimed_by: absent(string()),
  claimed_at: absent(string()),
  refreshed_at: absent(string()),
  done_at: absent(string()),
};

/** A chapter read before an update was asked for: where the reviewer's reading stopped. */
const BuildReadSchema = looseObject({
  chapter: string(),
  title: optional(fallback(nullable(string()), null), null),
  sha: optional(fallback(nullable(string()), null), null),
  at: string(),
});
export type BuildRead = Listed<InferOutput<typeof BuildReadSchema>>;

/**
 * A build request, as builds.json keeps it, by `repo#number` (or `story:<id>` for a local story's rebuild): "there's no story
 * for this PR yet", "bring it up to the PR's latest commit" (mode 'update') or "tell it again" (mode 'rebuild' or 'rebuild_from').
 */
const BuildSchema = looseObject({
  ...queued,
  repo: lenient(string()),
  number: optional(fallback(nullable(number()), null), null),
  url: optional(fallback(nullable(string()), null), null),
  status: picklist(['pending', 'done', 'failed']),
  mode: absent(picklist(['update', 'rebuild', 'rebuild_from'])),
  started_at: absent(string()),
  // an update
  base_sha: absent(string()),
  retell: absent(boolean()),
  since_sha: absent(string()),
  since_source: lenient(string()),
  reads: absent(array(BuildReadSchema)),
  story: lenient(string()),
  // a rebuild
  kind: absent(picklist(['github', 'local'])),
  from_step: absent(number()),
  guidance: absent(string()),
  told_from: lenient(string()),
  story_dir: lenient(string()),
  local: absent(
    looseObject({ repo_path: absent(string()), base: absent(string()), head: absent(string()) }),
  ),
  note: lenient(string()),
});
export type Build = Listed<InferOutput<typeof BuildSchema>>;
export const readBuild = reader(BuildSchema);

const RequestNoteSchema = looseObject({
  id: string(),
  path: string(),
  side: picklist(['L', 'R']),
  /** null for a note on a whole file */
  line: nullable(number()),
  body: string(),
  chapter: optional(fallback(nullable(number()), null), null),
  /** the note came from a drafted comment (Add to fix before push): the session confirms it before acting */
  from_draft: optional(fallback(boolean(), false), false),
});
export type RequestNote = Listed<InferOutput<typeof RequestNoteSchema>>;
const readNote = reader(RequestNoteSchema);

/** A fix request, as fixes.json keeps it, by request id: a batch of notes handed to a session. */
const FixRequestSchema = looseObject({
  ...queued,
  story: string(),
  repo: optional(fallback(nullable(string()), null), null),
  kind: picklist(['github', 'local']),
  title: optional(fallback(nullable(string()), null), null),
  url: optional(fallback(nullable(string()), null), null),
  branch: optional(fallback(nullable(string()), null), null),
  checkout: optional(fallback(nullable(string()), null), null),
  // a note the schema refuses is left out of this view, and stays in the file: it never takes its siblings with it
  notes: optional(
    fallback(
      pipe(
        array(unknown()),
        transform((notes) => notes.flatMap((note) => readNote(note) ?? [])),
      ),
      [],
    ),
    [],
  ),
  to: optional(fallback(nullable(string()), null), null),
  status: picklist(['pending', 'done', 'failed', 'taken_back']),
  sha: lenient(string()),
  fixed: absent(array(string())),
  why: lenient(string()),
  by: lenient(string()),
  // the run that accounts for the fix (once-upon fixed records or finds it)
  run: lenient(string()),
});
export type FixRequest = Listed<InferOutput<typeof FixRequestSchema>>;
export const readFixRequest = reader(FixRequestSchema);

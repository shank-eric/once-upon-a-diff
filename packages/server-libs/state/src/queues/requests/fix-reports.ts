/** A session's report on a fix request, and the reviewer taking one back. */
import type { FixRequest } from '@once-upon-a-diff/contracts/files/schemas';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { Inbox } from './inbox.ts';
import { failure, fixesQueue, locked, syncNotes } from './fix-store.ts';

/** The reviewer takes back a request nobody has reported on: its notes are drafts again, to edit or send again. */
export function takeBack(
  home: string,
  store: StoryStore,
  storyId: string,
  requestId: string,
): FixRequest {
  return locked(home, () => {
    const request = fixesQueue(home).finish(requestId, (found) => {
      if (found.story !== storyId) {
        throw failure(404, 'no such fix request');
      }
      if (found.status !== 'pending') {
        throw failure(409, `that request is ${found.status} already`);
      }
      return { status: 'taken_back' };
    });
    if (!request) {
      throw failure(404, 'no such fix request');
    }
    syncNotes(home, store, request.story);
    return request;
  });
}

/** What a session reports on a request: the commit that fixed it, or that it failed and why. */
export interface FixReport {
  sha?: string | null;
  fixed?: string[] | null;
  failed?: boolean;
  why?: string | null;
  by?: string | null;
  /** the run that accounts for the fix (once-upon fixed records or finds it) */
  run?: string | null;
  inbox?: Inbox | null;
}

/** A request that is no longer pending can't be reported on. */
function checkPending(found: FixRequest): void {
  if (found.status === 'taken_back') {
    throw failure(
      409,
      `the reviewer took ${found.id} back at ${found.done_at}; its notes are drafts again`,
    );
  }
  if (found.status !== 'pending') {
    throw failure(409, `${found.id} is ${found.status} already`);
  }
}

/**
 * What a report on `found` must pass: the request still pending, a sha unless it failed, and note ids that are in it. Returns the
 * ids it fixes. `reportFix` runs it under the lock; `once-upon fixed` runs it first, so it records no run for a report that will
 * be refused.
 */
export function checkFixReport(
  found: FixRequest,
  { sha = null, fixed = null, failed = false }: Pick<FixReport, 'sha' | 'fixed' | 'failed'>,
): string[] {
  checkPending(found);
  if (!failed && !sha) {
    throw failure(400, 'say which commit fixed it (--sha), or --failed with why');
  }
  const ids = found.notes.map((note) => note.id);
  const fixedIds = failed ? [] : fixed || ids;
  const unknown = fixedIds.filter((id) => !ids.includes(id));
  if (unknown.length) {
    throw failure(400, `not in ${found.id}: ${unknown.join(', ')}`);
  }
  return fixedIds;
}

const orNull = <T>(value: T | null | undefined): T | null => value ?? null;

/** What a report changes on its request: the status, and what the session said. */
function reportEnding(found: FixRequest, report: FixReport) {
  const failed = !!report.failed;
  return {
    status: failed ? ('failed' as const) : ('done' as const),
    sha: orNull(report.sha),
    fixed: checkFixReport(found, report),
    why: report.why || null,
    by: orNull(report.by),
    ...(report.run ? { run: report.run } : {}),
  };
}

/** The inbox entry for a report. */
const reportedEntry = (request: FixRequest, report: FixReport) => ({
  type: 'fix' as const,
  action: report.failed ? ('failed' as const) : ('fixed' as const),
  story: request.story,
  repo: request.repo,
  request: request.id,
  sha: orNull(report.sha),
  notes: request.fixed || [],
  by: orNull(report.by),
});

/**
 * The session reports on a request (`once-upon fixed`): the notes it fixed in `sha` (all of them unless `fixed`
 * names some), or `failed` with why. Notes it didn't fix go back to the drafts with why.
 */
export function reportFix(
  home: string,
  store: StoryStore,
  requestId: string,
  report: FixReport = {},
): FixRequest {
  const request = locked(home, () => {
    const reported = fixesQueue(home).finish(requestId, (found) => reportEnding(found, report));
    if (!reported) {
      throw failure(404, `no fix request ${requestId}`);
    }
    syncNotes(home, store, reported.story);
    return reported;
  });
  report.inbox?.append(reportedEntry(request, report));
  return request;
}

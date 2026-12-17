import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { recordFix, type RecordedFix } from '@once-upon-a-diff/core/features/runs/service';
import {
  carryReport,
  clearForNewWork,
} from '@once-upon-a-diff/core/features/review/carry-approval';
import { plural } from '@once-upon-a-diff/terms/text';
import type { FixRequest } from '@once-upon-a-diff/state/queues/requests/fixes/index';
import { err } from '../output.ts';
import { cwdOf } from '../run-context.ts';

function approvalSaid(home: string, found: RecordedFix, sha: string): string | null {
  const report = found.finished ? carryReport(home, found.finished) : null;
  const cleared =
    !report?.carried && found.card
      ? clearForNewWork(home, { card: found.card, role: 'fixer', reported: sha })
      : null;
  return report?.said ?? cleared;
}

function recordedSaid(home: string, request: FixRequest, found: RecordedFix, sha: string): string {
  if (found.covered) {
    return ` Covered by run ${found.run ?? 'already on the card'}.`;
  }
  const said = approvalSaid(home, found, sha);
  return (
    ` Recorded as a fixer run on ${found.card}${found.madeCard ? ` (no open card on ${request.branch}: made it)` : ''}` +
    (said ? `; ${said}.` : '.')
  );
}

/**
 * Every fix request ends as a run on the branch's card: the fix `--sha` is recorded as a done fixer run, unless a run already
 * accounts for it (core/features/runs/record-fix.ts). Returns what to say about it, and the run's id for the request.
 */
export async function recordedRun({
  home,
  request,
  sha,
  noteIds,
  consumer,
  sid,
}: {
  home: string;
  request: FixRequest;
  sha: string;
  noteIds: string[] | null;
  consumer: string;
  sid: string | null;
}): Promise<{ run: string | null; said: string }> {
  const dir = new StoryStore({ home }).dirOf(request.story);
  const repo = request.repo ?? (dir ? storyRepo(readMeta(dir)) : null);
  if (!repo || !request.branch) {
    return {
      run: null,
      said: ' No run recorded: the request names no repo or branch, so the board cannot tie the fix to a card.',
    };
  }
  const found: RecordedFix = await recordFix(
    home,
    {
      repo,
      branch: request.branch,
      sha,
      checkout: request.checkout,
      since: request.claimed_at ?? request.requested_at,
      task: `fix request ${request.id}: ${plural(noteIds?.length ?? request.notes.length, 'note')}`,
      session: ownSession(),
      sid,
      by: consumer,
    },
    { warn: (line) => err(line + '\n'), cwd: cwdOf() },
  );
  return { run: found.run, said: recordedSaid(home, request, found, sha) };
}

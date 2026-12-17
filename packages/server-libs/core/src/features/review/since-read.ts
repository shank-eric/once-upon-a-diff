/*
 * "Since you read it": a local story's branch change as it was when a chapter was read against what it is now, per file, with
 * the commits main gained in between left out (adapters/git interdiffText). A conflicted replay answers nothing available:
 * `once-upon since` prints the `git range-diff` for that case, so the page names it instead of showing a mixed diff.
 */
import { commitOf, interdiffText, mergeBase } from '@once-upon-a-diff/adapters/git';
import { parseUnifiedDiff } from '@once-upon-a-diff/stories/diff';
import { localFilesOf } from '@once-upon-a-diff/stories/local/diff';
import { gitDirOf } from '@once-upon-a-diff/stories/git-dir';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { liveRange } from './freshness.ts';
import { commandFor } from './since.ts';
import type { SinceReadView } from '@once-upon-a-diff/contracts/types';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

type Commits = { base: string; head: string };

const answer = (
  available: boolean,
  reason: string | null,
  ends: Pick<SinceReadView, 'from' | 'to' | 'command'>,
  files: SinceReadView['files'] = [],
): SinceReadView => ({ available, reason, ...ends, files });

/** The branch's own change between two ranges as files, or the reason git can't separate it from main's. */
function ownChange(
  repo: string,
  then: Commits,
  now: Commits,
): SinceReadView['files'] | { reason: string } {
  const result = interdiffText(repo, then, now);
  if ('reason' in result) {
    return result;
  }
  const diff = parseUnifiedDiff(result.text);
  return localFilesOf([...diff.keys()], diff, null, {});
}

/** The base a read head had when the read kept none: where it left the current base (never the told base, which a retell moved). */
function baseOfHead(repo: string, head: string, nowBase: string): string | null {
  try {
    return mergeBase(repo, head, nowBase);
  } catch {
    return null;
  }
}

/** Why a comparison can't start: not a local story, or a commit it needs is unknown. Null when it can. */
function missingFor(meta: StoryMeta, commits: (string | null)[]): string | null {
  if (meta.kind !== 'local' || !meta.repo_path) {
    return 'only a local story can compare its commits';
  }
  return commits.every(Boolean) ? null : 'the story has no commit to compare';
}

/** `sha` is the head the chapter was read at, `thenBase` the base it had (found from the head when the read kept none). */
export function sinceReadView(
  meta: StoryMeta,
  sha: string | null,
  thenBase: string | null,
): SinceReadView {
  const now = liveRange(meta);
  const ends = { from: sha, to: now.head, command: null as string | null };
  const missing = missingFor(meta, [sha, now.head, now.base]);
  if (missing) {
    return answer(false, missing, ends);
  }
  const repo = gitDirOf(meta);
  const base =
    thenBase ||
    (commitOf(repo, sha as string) ? baseOfHead(repo, sha as string, now.base as string) : null);
  if (!base) {
    return answer(false, 'the base the chapter was read against is not known', ends);
  }
  if (sha === now.head) {
    return answer(true, null, ends);
  }
  // missingFor said every commit is known
  const then = { base: base as string, head: sha as string };
  const live = { base: now.base as string, head: now.head as string };
  ends.command = commandFor(true, {
    thenBase: then.base,
    sinceSha: then.head,
    base: live.base,
    head: live.head,
  });
  if (!commitOf(repo, then.head) || !commitOf(repo, then.base)) {
    return answer(false, `git doesn't have the commit ${shortSha(then.head)} any more`, ends);
  }
  const files = ownChange(repo, then, live);
  if ('reason' in files) {
    return answer(false, files.reason, ends);
  }
  return answer(true, null, { ...ends, command: null }, files);
}

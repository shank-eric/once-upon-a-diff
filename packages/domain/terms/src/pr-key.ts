const COMMIT_RANGE =
  /^\/[^/]+\/[^/]+\/pull\/\d+\/(?:files|changes)\/([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})\/?$/;

/** GitHub's diff of a commit range in a PR: /owner/repo/pull/N/files/<from>..<to> (or /changes/…). {from, to} or null. */
export function rangeOfPath(
  pathname: string | null | undefined,
): { from: string; to: string } | null {
  const match = COMMIT_RANGE.exec(String(pathname || ''));
  return match ? { from: match[1], to: match[2] } : null;
}

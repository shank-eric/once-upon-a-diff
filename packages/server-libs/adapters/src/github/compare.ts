/** Comparing two commits (REST). */
import type { ChangedFile, CodeHost, Comparison } from '../host-types.ts';
import type { Gh } from './run.ts';

/** GitHub's compare of two commits: just what's read here. */
interface RawCompare {
  status?: string;
  ahead_by?: number;
  commits?: unknown[];
  files?: { filename: string; previous_filename?: string; status?: string; patch?: string }[];
}

const CHANGE: Record<string, ChangedFile['change']> = {
  added: 'created',
  removed: 'deleted',
  renamed: 'renamed',
};
const COMPARE_STATUS = new Set(['ahead', 'behind', 'diverged', 'identical']);

function comparisonOf(raw: RawCompare): Comparison {
  let ahead: number | null = null;
  if (Number.isFinite(raw.ahead_by)) {
    ahead = raw.ahead_by as number;
  } else if (Array.isArray(raw.commits)) {
    ahead = raw.commits.length;
  }
  return {
    status: COMPARE_STATUS.has(raw.status as string)
      ? (raw.status as Comparison['status'])
      : 'unknown',
    ahead,
    files: (raw.files || []).map((file) => ({
      path: file.filename,
      ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
      change: CHANGE[file.status as string] || 'modified',
      ...(file.patch === undefined ? {} : { patch: file.patch }),
    })),
  };
}

export const compareCalls = ({ api }: Gh): Pick<CodeHost, 'compare'> => ({
  async compare(repo, from, toSha) {
    return comparisonOf(await api<RawCompare>(`repos/${repo}/compare/${from}...${toSha}`));
  },
});

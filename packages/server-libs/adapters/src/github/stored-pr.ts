/** The PR file the gather step stores (pr.json, from `gh pr view --json`), read into our own StoredPr. */
import path from 'node:path';
import type { StoredPr } from '../host-types.ts';
import { readJson, writeJsonAtomic } from '../stores/fs/json-file.ts';

interface RawStoredPr {
  url?: string;
  number?: number;
  title?: string;
  author?: { login?: string } | null;
  baseRefName?: string;
  headRefName?: string;
  baseRefOid?: string;
  headRefOid?: string;
  state?: string;
  isDraft?: boolean;
  reviewDecision?: string | null;
  mergeStateStatus?: string | null;
  createdAt?: string;
  updatedAt?: string;
  mergedAt?: string | null;
  body?: string;
  reviewRequests?: { login?: string; name?: string; slug?: string }[];
  commits?: { oid: string; committedDate: string; messageHeadline: string; messageBody: string }[];
  reviews?: {
    author?: { login?: string } | null;
    state: string;
    submittedAt: string;
    body: string;
  }[];
}

const lower = (word: string | null | undefined) => word?.toLowerCase() ?? word;

/** A parsed pr.json in our words; null when it is not an object. */
export function parseStoredPr(raw: unknown): StoredPr | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const pr = raw as RawStoredPr;
  return {
    number: pr.number,
    url: pr.url,
    repo: (pr.url || '').split('/').slice(3, 5).join('/'),
    title: pr.title,
    author: pr.author?.login,
    baseBranch: pr.baseRefName,
    headBranch: pr.headRefName,
    baseOid: pr.baseRefOid,
    headOid: pr.headRefOid,
    state: lower(pr.state),
    draft: pr.isDraft,
    decision: lower(pr.reviewDecision),
    mergeState: lower(pr.mergeStateStatus),
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt,
    body: pr.body,
    requested: (pr.reviewRequests || []).map((who) => who.login || who.name || who.slug),
    commits: (pr.commits || []).map((commit) => ({
      oid: commit.oid,
      at: commit.committedDate,
      subject: commit.messageHeadline,
      body: commit.messageBody,
    })),
    reviews: (pr.reviews || []).map((review) => ({
      author: review.author?.login,
      verdict: lower(review.state),
      at: review.submittedAt,
      body: review.body,
    })),
  };
}

/** The PR stored in `dir` (its pr.json), or null when the file is missing or not JSON. */
export const readStoredPr = (dir: string): StoredPr | null =>
  parseStoredPr(readJson<unknown>(path.join(dir, 'pr.json'), null));

/** Writes `pr` as the pr.json in `dir` (the gather step's file, in the host's words), so a story can be published over a PR it was not gathered from. */
export function writeStoredPr(
  dir: string,
  pr: {
    number: number;
    url: string | null;
    title: string;
    author: string | null;
    headBranch: string | null;
    baseOid: string;
    headOid: string;
    repo: string;
  },
): void {
  writeJsonAtomic(path.join(dir, 'pr.json'), {
    number: pr.number,
    url: pr.url,
    title: pr.title,
    author: pr.author ? { login: pr.author } : null,
    headRefName: pr.headBranch,
    baseRefOid: pr.baseOid,
    headRefOid: pr.headOid,
    state: 'OPEN',
    repo: pr.repo,
  });
}

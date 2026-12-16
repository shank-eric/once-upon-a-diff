/*
 * `once-upon story brief`: what Claude reads to plan a story: files, commits, reviews, threads, CI, viewed, and each hunk's
 * id, with the numbered diff written to D/hunks.txt. A local story passes --repo R --base B --head H in place of pr.json.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { commitsBetween, diffText, revParse } from '@once-upon-a-diff/adapters/git';
import { writeFileAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { parseUnifiedDiff } from './diff.ts';
import { numberedHunk } from './fragments.ts';
import { hunkIdsOf, type HunkEntry } from './hunk-ids.ts';
import { LOCKFILES } from './hunk-coverage.ts';
import { baseOidOf } from './local-diff.ts';
import { clip, hasRange, load, ownersOf } from './story-tool.ts';
import type { HunkOwners } from './commit-hunks.ts';
import type { DiffFile, DiffHunk } from '@once-upon-a-diff/contracts/types';
import type { RangeOpts, StoryOpts, StoryRun, Thread } from './story-tool.ts';

/** A stored PR's lowercase word as the brief has always printed the host's: upper case. */
const wire = (word: string | null | undefined) => word?.toUpperCase() ?? word;

const changedLines = (hunk: DiffHunk) => ({
  added: hunk.lines.filter((line) => line.startsWith('+')).length,
  removed: hunk.lines.filter((line) => line.startsWith('-')).length,
});

/** The brief's totals over a diff's files. */
const totalsOf = (files: DiffFile[]) => ({
  files: files.length,
  added: files.reduce((sum, file) => sum + file.stats.added, 0),
  removed: files.reduce((sum, file) => sum + file.stats.removed, 0),
});

/** The hunks of a diff for the brief: [{id, path, side, start, end, added, removed, header}], and ids by file. */
function hunkList(diff: Map<string, DiffFile>) {
  const entries = hunkIdsOf(diff);
  const hunks = entries.map((entry) => ({
    id: entry.id,
    path: entry.rel,
    side: entry.side,
    start: entry.start,
    end: entry.end,
    ...changedLines(entry.hunk),
    header: entry.hunk.header,
  }));
  const idsOf = (rel: string) =>
    entries.filter((entry) => entry.rel === rel).map((entry) => entry.id);
  return { entries, hunks, idsOf };
}

const madeBy = (entry: HunkEntry, owners?: HunkOwners | null) =>
  (owners?.get(entry.id) || [])
    .map((part) => `commit ${part.commit} ${part.side}${part.start}-${part.end}`)
    .join('; ');

function hunkBlock(entry: HunkEntry, owners?: HunkOwners | null): string[] {
  const { added, removed } = changedLines(entry.hunk);
  const made = madeBy(entry, owners);
  return [
    `## ${entry.id}  ${entry.side}${entry.start}-${entry.end}  +${added} -${removed}  ${entry.hunk.header}${made ? `  [made by ${made}]` : ''}`.trimEnd(),
    ...numberedHunk(entry.hunk),
  ];
}

const needsNoRefs = (file: DiffFile) => file.kind === 'deleted' || LOCKFILES.test(file.rel);

function fileBlock(file: DiffFile, own: HunkEntry[], owners?: HunkOwners | null): string[] {
  const head = `### ${file.rel} (${file.binary ? 'binary' : file.kind}, +${file.stats.added} -${file.stats.removed})`;
  if (file.binary || !own.length) {
    return [head, ''];
  }
  if (needsNoRefs(file)) {
    return [
      `${head} ${own[0].id}-${own[own.length - 1].id}: listing the file covers it, no refs needed`,
      '',
    ];
  }
  return [head, ...own.flatMap((entry) => hunkBlock(entry, owners)), ''];
}

/**
 * hunks.txt: the diff as the storyteller reads it, one block per hunk under its id with the line numbers to cite (R new
 * side, L old side). A deleted file or a lockfile needs no refs (listing it covers it), so it prints only its header.
 */
function hunksText(
  diff: Map<string, DiffFile>,
  entries: HunkEntry[],
  owners?: HunkOwners | null,
): string {
  const head = [
    'Hunk ids for chapters.json: a chapter lists `"hunks": ["h7", "h8"]` and each id becomes a ref on that hunk (the file must be in the chapter\'s `files`).',
    '',
  ];
  const ownOf = (file: DiffFile) => entries.filter((entry) => entry.rel === file.rel);
  const blocks = [...diff.values()].flatMap((file) => fileBlock(file, ownOf(file), owners));
  return head.concat(blocks).join('\n');
}

/**
 * The brief of a local story (no pr.json): `--repo <checkout> --base <ref> --head <ref>`, the range `once-upon local`
 * tells. The commits and the diff are the range's, as the local flow makes them.
 */
function localBrief(opts: RangeOpts) {
  const repo = path.resolve(opts.repo);
  const headOid = revParse(repo, opts.head);
  const baseOid = headOid && baseOidOf(repo, opts.base, headOid); // the merge-base, as the local flow diffs
  if (!baseOid || !headOid) {
    throw new Error(`can't resolve ${opts.base}..${opts.head} in ${repo}`);
  }
  return {
    diff: parseUnifiedDiff(diffText(repo, baseOid, headOid)),
    local: {
      repo,
      base: opts.base,
      head: opts.head,
      base_oid: baseOid,
      head_oid: headOid,
      title: `${path.basename(repo)}: ${opts.base}..${opts.head}`,
    },
    commits: commitsBetween(repo, baseOid, headOid).map((commit) => ({
      sha: commit.sha.slice(0, 9),
      at: commit.at,
      subject: commit.subject,
    })),
  };
}

function printLocalBrief(opts: StoryOpts & RangeOpts, run: StoryRun) {
  const local = localBrief(opts);
  const { entries, hunks: plain, idsOf } = hunkList(local.diff);
  const owners = ownersOf(opts, local.diff, (line) => run.say(line));
  const hunks = plain.map((hunk) => {
    const parts = owners?.get(hunk.id);
    return parts
      ? { ...hunk, commits: parts.map(({ commit, start, end }) => ({ commit, start, end })) }
      : hunk;
  });
  writeFileAtomic(path.join(opts.dir, 'hunks.txt'), hunksText(local.diff, entries, owners));
  run.extra.hunks = hunks.length;
  const files = [...local.diff.values()];
  run.print(
    `${JSON.stringify(
      {
        local: local.local,
        totals: totalsOf(files),
        files: files.map((file) => ({
          rel: file.rel,
          kind: file.kind,
          stats: file.stats,
          hunks: idsOf(file.rel),
        })),
        commits: local.commits,
        hunks,
      },
      null,
      2,
    )}\n`,
  );
}

function printPrBrief(dir: string, run: StoryRun) {
  const { pr, diff, threads, checks, viewed } = load(dir);
  const files = [...diff.values()];
  const { entries, hunks, idsOf } = hunkList(diff);
  writeFileAtomic(path.join(dir, 'hunks.txt'), hunksText(diff, entries));
  run.extra.hunks = hunks.length;
  const byPath: Record<string, Thread[]> = {};
  for (const thread of threads) {
    (byPath[thread.path] ||= []).push(thread);
  }
  const checksByState: Record<string, number> = {};
  for (const check of checks) {
    checksByState[check.bucket] = (checksByState[check.bucket] || 0) + 1;
  }
  const brief = {
    pr: {
      repo: pr.repo,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: pr.author,
      base: pr.baseBranch,
      head: pr.headBranch,
      base_oid: pr.baseOid,
      head_oid: pr.headOid,
      state: wire(pr.state),
      draft: pr.draft,
      decision: wire(pr.decision),
      merge_state: wire(pr.mergeState),
      created: pr.createdAt,
      updated: pr.updatedAt,
      merged: pr.mergedAt,
      body: pr.body,
      requested: pr.requested,
    },
    totals: totalsOf(files),
    files: files.map((file) => ({
      rel: file.rel,
      kind: file.kind,
      stats: file.stats,
      threads: (byPath[file.rel] || []).length,
      viewed: viewed.get(file.rel) || null,
      hunks: idsOf(file.rel),
    })),
    hunks,
    commits: pr.commits.map((commit) => ({
      sha: commit.oid.slice(0, 9),
      at: commit.at,
      subject: commit.subject,
      body: clip(commit.body, 400),
    })),
    reviews: pr.reviews.map((review) => ({
      by: review.author,
      state: wire(review.verdict),
      at: review.at,
      body: clip(review.body, 400),
    })),
    threads: threads.map((thread) => ({
      path: thread.path,
      line: thread.line,
      resolved: thread.resolved,
      outdated: thread.outdated,
      posts: thread.posts.map((post) => ({ by: post.by, at: post.at, body: clip(post.body, 500) })),
    })),
    ci: {
      counts: checksByState,
      failing: checks
        .filter((check) => check.bucket === 'fail')
        .map((check) => ({ name: check.name, link: check.link })),
    },
  };
  run.print(JSON.stringify(brief, null, 2) + '\n');
}

/** Prints the brief as JSON and writes D/hunks.txt: from D/pr.json, or for a local story from its --repo, --base and --head. */
export async function briefStory(opts: StoryOpts, run: StoryRun) {
  const { dir } = opts;
  if (existsSync(path.join(dir, 'pr.json'))) {
    printPrBrief(dir, run);
    return;
  }
  if (!hasRange(opts)) {
    throw new Error(
      `no pr.json in ${dir}: for a local story pass --repo <checkout> --base <ref> --head <ref>`,
    );
  }
  printLocalBrief(opts, run);
}

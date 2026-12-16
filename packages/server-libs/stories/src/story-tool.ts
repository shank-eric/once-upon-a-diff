/*
 * The story commands' shared ground (`once-upon story <verb>`: brief, build, check, publish, slice, merge): the options a
 * verb reads, the run it reports through, the shapes of the files gather.sh fills, and the reads over a story's scratch
 * folder. The CLI (cli/src/commands/story-verbs.ts) parses the command line, makes the run and calls a verb; nothing here
 * touches the process, so a verb can be run and read in a test.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { revParse, diffText, commitDiffTexts } from '@once-upon-a-diff/adapters/git';
import { readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import type { StoredPr } from '@once-upon-a-diff/adapters/host-types';
import { readStoredPr } from '@once-upon-a-diff/foundation/gh';
import { homeDir } from '@once-upon-a-diff/foundation/settings';
import { storyIdForPr } from '@once-upon-a-diff/terms/ids';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import { parseUnifiedDiff } from './diff.ts';
import { hunkOwners, type HunkOwners } from './commit-hunks.ts';
import { baseOidOf } from './local-diff.ts';
import { StoryStore } from './store.ts';
import type { Plan } from './chapters.ts';
import type { TimingExtra } from './timings.ts';

/** What a story verb reads from its command line (the CLI parses it; `dir` is always there). */
export interface StoryOpts {
  dir: string;
  /** build and check read this plan instead of D/chapters.json */
  chapters?: string;
  /** a local story's range, in place of pr.json */
  repo?: string;
  base?: string;
  head?: string;
  /** slice and merge read this diff instead of D/pr.diff */
  diff?: string;
  chapter?: string;
  /** the agent a published story binds to (a string only) */
  agent?: string;
  /** the card a published PR story is recorded on (a string only) */
  card?: string;
  final?: boolean;
  clear?: boolean;
  noBridge?: boolean;
  allowUncovered?: boolean;
  allowMissing?: boolean;
  /** shoot: the published story folder (shots/ goes in it) and the screens file (default D/screens.json) */
  storyDir?: string;
  screens?: string;
}

/**
 * What a verb reports through: `say` is a line on stderr, `print` is text on stdout, `fail` is exit status 1 without a
 * throw (a check that found fails, a merge that refused a fragment), and `extra` is what the timings line of the run adds.
 */
export interface StoryRun {
  say(line: string): void;
  print(text: string): void;
  fail(): void;
  extra: TimingExtra;
}

/** threads.json, from gather.sh. */
export interface Thread {
  path: string;
  line: number | null;
  resolved: boolean;
  outdated: boolean;
  posts: { by: string; at: string; body: string }[];
}

/** checks.json, from `gh pr checks --json`. */
export interface Check {
  name: string;
  bucket: string;
  link?: string;
}

/** One file's line in file-map.json. */
export interface MapFile {
  chapters: number[];
  partial_in: number[];
  finished_in: number | null;
}

/** D/chapters.json, or the plan at `file` (`--chapters`); throws when there is none to read. */
export function readPlan(file: string): Plan {
  const plan = readJson<Plan>(file);
  if (!plan) {
    throw new Error(`no chapters.json to read at ${file}`);
  }
  return plan;
}

/** viewed.tsv from gather.sh: `<state>\t<path>` per line, as a map by path (empty when there is none). */
export function readViewed(dir: string): Map<string, string> {
  const file = path.join(dir, 'viewed.tsv');
  const out = new Map<string, string>();
  if (!existsSync(file)) {
    return out;
  }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [state, rel] = line.split('\t');
    if (rel) {
      out.set(rel, state);
    }
  }
  return out;
}

/** What gather.sh left in `dir`: pr.json (required), the parsed pr.diff, threads, checks and viewed. */
export function load(dir: string) {
  const pr = readStoredPr(dir);
  if (!pr) {
    throw new Error(`no pr.json in ${dir}`);
  }
  const diff = parseUnifiedDiff(readFileSync(path.join(dir, 'pr.diff'), 'utf8'));
  const threads = readJson<Thread[]>(path.join(dir, 'threads.json'), []) ?? [];
  const checks = readJson<Check[]>(path.join(dir, 'checks.json'), []) ?? [];
  const viewed = readViewed(dir);
  return { pr, diff, threads, checks, viewed };
}

export const clip = (text: string | undefined, max: number) =>
  text && text.length > max ? `${text.slice(0, max)}…` : text;

/** Options that name a local story's range. */
export type RangeOpts = StoryOpts & { repo: string; base: string; head: string };

/** Whether the options name a local story's range (`--repo`, `--base` and `--head`, all with a value). */
export function hasRange(opts: StoryOpts): opts is RangeOpts {
  return (
    typeof opts.repo === 'string' && typeof opts.base === 'string' && typeof opts.head === 'string'
  );
}

/** Who made each hunk of a range's diff, by commit (commit-hunks.ts); null without `--repo --base --head`, or for a range with a merge commit. */
export function ownersOf(
  opts: StoryOpts,
  diff: Map<string, DiffFile>,
  say?: (line: string) => void,
): HunkOwners | null {
  if (!hasRange(opts)) {
    return null;
  }
  const repo = path.resolve(opts.repo);
  const baseOid = baseOidOf(repo, opts.base, revParse(repo, opts.head));
  const texts = commitDiffTexts(repo, baseOid, opts.head);
  if (!texts) {
    say?.(
      'note: the range has a merge commit, so hunks are not placed by commit (rebase the branch onto its base to use per-commit chapters)',
    );
    return null;
  }
  return hunkOwners(
    texts.map((one) => ({ sha: one.sha, diff: parseUnifiedDiff(one.text) })),
    diff,
  );
}

/**
 * The diff `slice` and `merge` read: `--diff <file>`, else a local story's range (`--repo <checkout> --base <ref> --head <ref>`,
 * made as the local flow makes its diff), else D/pr.diff, or local.diff for a published local story (which keeps its own).
 */
export function diffOf(opts: StoryOpts): Map<string, DiffFile> {
  if (hasRange(opts)) {
    const repo = path.resolve(opts.repo);
    return parseUnifiedDiff(
      diffText(repo, baseOidOf(repo, opts.base, revParse(repo, opts.head)), opts.head),
    );
  }
  const stored = path.join(
    opts.dir,
    existsSync(path.join(opts.dir, 'pr.diff')) ? 'pr.diff' : 'local.diff',
  );
  const file = typeof opts.diff === 'string' ? path.resolve(opts.diff) : stored;
  if (!existsSync(file)) {
    throw new Error(
      `no diff to read: ${file} is missing. For a local story pass --repo <checkout> --base <ref> --head <branch> (or --diff <file>)`,
    );
  }
  return parseUnifiedDiff(readFileSync(file, 'utf8'));
}

/**
 * The chapters.json the bridge already serves for the PR in `dir` (its pr.json), whose unchanged chapters a telling may
 * leave as they are; null for a story not published yet, a local story, or when `dir` is the served folder itself.
 */
export function servedPlan(dir: string, given?: StoredPr): Plan | null {
  const pr = given || readStoredPr(dir);
  const repo = pr ? pr.repo : '';
  if (!pr || !repo || !pr.number) {
    return null;
  }
  const served = new StoryStore({ home: homeDir() }).dirOf(storyIdForPr(repo, pr.number));
  if (!served || path.resolve(served) === path.resolve(dir)) {
    return null;
  }
  return readJson<Plan>(path.join(served, 'chapters.json'));
}

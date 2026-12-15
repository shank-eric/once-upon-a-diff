/*
 * git, through the CLI, in a checkout: rev-parse, the branch name, the diff, a file's text at a commit and the commits, plus runGitAsync for the slow
 * ones that reach origin (ls-remote, and the push behind the page's Create pull request, in core/src/features/publishing/pull-request.ts).
 */
import { defaultBranchCandidates } from '@once-upon-a-diff/terms/default-branch';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { LocalCommit } from '@once-upon-a-diff/contracts/types';
import type { RunResult, Runner } from './os.ts';

/** What `runGit` can be told: a kill timeout (none when 0 or unset), stderr dropped, or text for git's stdin. */
export interface RunGitOptions {
  timeoutMs?: number;
  quiet?: boolean;
  input?: string;
}

/**
 * Runs git in a checkout and returns stdout, untrimmed (throws on a non-zero exit). stderr goes into the thrown error,
 * or nowhere with `quiet`. With `timeoutMs` a call that takes longer is killed and throws. `input` is piped to stdin.
 */
export const runGit = (repo: string, args: string[], options: RunGitOptions = {}): string =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: [
      options.input === undefined ? 'ignore' : 'pipe',
      'pipe',
      options.quiet ? 'ignore' : 'pipe',
    ],
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
  });

/** `git --version`'s output, or null when git can't be run. */
export function gitVersionText(): string | null {
  try {
    return execFileSync('git', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** Flags on every git call the board makes: no fsmonitor daemon to wedge on, and no index lock taken by a status. */
const GIT_FLAGS = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];

/**
 * Runs git in a folder through an injected program runner (a test passes its own to count or hold up calls), with the
 * board's flags (GIT_FLAGS). Resolves like the runner does: never rejects, and says when it was killed at the limit.
 */
export const gitVia = (
  run: Runner,
  cwd: string,
  args: string[],
  timeoutMs: number,
): Promise<RunResult> => run('git', ['-C', cwd, ...GIT_FLAGS, ...args], timeoutMs);

/**
 * Runs git in a checkout without blocking the bridge: resolves to {code, stdout, stderr, killed}, never rejects
 * (`killed` is true when it ran past `timeout`). It never prompts (GIT_TERMINAL_PROMPT=0), so a missing credential fails instead of hanging.
 */
export function runGitAsync(
  repo: string,
  args: string[],
  { timeout = 20000 } = {},
): Promise<{ code: number; stdout: string; stderr: string; killed?: boolean }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', repo, ...args],
      {
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) => {
        let code = 0;
        if (err) {
          code = typeof err.code === 'number' ? err.code : 1;
        }
        resolve({
          code,
          stdout,
          stderr: stderr || (err ? err.message : ''),
          killed: err?.killed === true,
        });
      },
    );
  });
}

/**
 * Runs a `git push` (`args` is the whole argument list, `push` first) in a checkout, waiting up to 5 minutes (a pre-push hook
 * may run checks). Resolves to git's lines; rejects with them on failure.
 */
export async function gitPush(repo: string, args: string[]): Promise<string> {
  const pushed = await runGitAsync(repo, args, { timeout: 5 * 60 * 1000 });
  const output = `${pushed.stdout}${pushed.stderr}`.trim();
  if (pushed.code !== 0) {
    throw new Error(output || 'git push failed');
  }
  return output;
}

export const revParse = (repo: string, ref: string): string =>
  runGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).trim();

/**
 * How many commits a branch has that no remote ref holds (the worktree scanner's "unpushed", run from any checkout of the repo), or null
 * when git cannot say (no such folder or branch).
 */
export function unpushedCount(dir: string, branch: string): number | null {
  try {
    const count = Number.parseInt(
      runGit(dir, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes', '--'], {
        quiet: true,
        timeoutMs: 10000,
      }),
    );
    return Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

export type RefTip = { state: 'found'; sha: string } | { state: 'absent' } | { state: 'failed' };

/** Where a ref points: `absent` when git says there is no such ref (exit 1), `failed` when git could not say (no repo, a timeout, a crash). */
export function refTip(repo: string, ref: string, timeoutMs?: number): RefTip {
  try {
    const sha = runGit(
      repo,
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
      { quiet: true, timeoutMs },
    ).trim();
    return sha ? { state: 'found', sha } : { state: 'absent' };
  } catch (error) {
    return (error as { status?: number | null }).status === 1
      ? { state: 'absent' }
      : { state: 'failed' };
  }
}

/** `git worktree list --porcelain` run in a folder (throws when it is no git folder): the worktrees of the repo it belongs to. */
export const worktreeList = (dir: string): string =>
  runGit(dir, ['worktree', 'list', '--porcelain'], { quiet: true, timeoutMs: 10000 });

/** Whether the repo has a local branch of that name (never asks a remote). */
export function hasLocalBranch(repo: string, branch: string): boolean {
  try {
    runGit(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { quiet: true });
    return true;
  } catch {
    return false;
  }
}

/** `git worktree add <dir> <branch>`: checks an existing local branch out in a new worktree folder (throws when git refuses). */
export const worktreeAdd = (repo: string, dir: string, branch: string): string =>
  runGit(repo, ['worktree', 'add', '--quiet', dir, branch], { timeoutMs: 60000 });

/** One linked or main worktree as `git worktree list --porcelain` gives it. */
export interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  /** why git thinks its folder is gone, when it does */
  prunable: string | null;
}

/** The entries of `git worktree list --porcelain` output, the main worktree first. */
export function parseWorktreeEntries(text: string): WorktreeEntry[] {
  const found: WorktreeEntry[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').map((line) => line.trimEnd());
    const dir = lines.find((line) => line.startsWith('worktree '));
    if (!dir) {
      continue;
    }
    const branch = lines.find((line) => line.startsWith('branch '));
    const head = lines.find((line) => line.startsWith('HEAD '));
    const prunable = lines.find((line) => line === 'prunable' || line.startsWith('prunable '));
    found.push({
      path: dir.slice('worktree '.length).trim(),
      head: head ? head.slice('HEAD '.length).trim() : null,
      branch: branch
        ? branch
            .slice('branch '.length)
            .trim()
            .replace(/^refs\/heads\//, '')
        : null,
      detached: lines.includes('detached'),
      locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
      prunable: prunable ? prunable.slice('prunable'.length).trim() || 'prunable' : null,
    });
  }
  return found;
}

export const topLevel = (repo: string): string =>
  runGit(repo, ['rev-parse', '--show-toplevel']).trim();

/**
 * Makes origin/<branch> the branch's upstream, with no push (after a push of a sha, which sets none). Resolves to whether
 * git took it.
 */
export async function setUpstream(repo: string, branch: string): Promise<boolean> {
  const set = await runGitAsync(repo, [
    'branch',
    `--set-upstream-to=origin/${branch}`,
    '--end-of-options',
    branch,
  ]);
  return set.code === 0;
}

/** The best common ancestor of two refs, as a full sha (throws when they share none). */
export const mergeBase = (repo: string, first: string, second: string): string =>
  runGit(repo, ['merge-base', '--end-of-options', first, second]).trim();

/** The local branches whose tip is exactly this commit, sorted by name. */
function branchesAt(repo: string, oid: string): string[] {
  return runGit(repo, ['for-each-ref', `--points-at=${oid}`, '--format=%(refname)', 'refs/heads'])
    .split('\n')
    .map((line) => line.trim().replace(/^refs\/heads\//, ''))
    .filter(Boolean)
    .sort();
}

/** The local branches that hold this commit (it is their tip or behind it), sorted by name; none when git can't say. */
export function branchesContaining(repo: string, oid: string): string[] {
  try {
    return runGit(repo, ['for-each-ref', `--contains=${oid}`, '--format=%(refname)', 'refs/heads'])
      .split('\n')
      .map((line) => line.trim().replace(/^refs\/heads\//, ''))
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The branch a ref names in the checkout: the current branch for HEAD, the ref itself when it is a local branch
 * (`feat/x` or `refs/heads/feat/x`). Any other ref (a sha of any length, a tag, a remote branch) names the local branch
 * whose tip it resolves to: the only one, else the checkout's current branch when HEAD is that commit, else none, and
 * `ambiguous` lists the branches that tied. Null too for a commit no branch points at.
 */
export function branchOfRef(
  repo: string,
  ref: string,
): { branch: string | null; ambiguous: string[] } {
  if (ref === 'HEAD') {
    return { branch: branchName(repo), ambiguous: [] };
  }
  const name = ref.replace(/^refs\/heads\//, '');
  try {
    runGit(repo, ['show-ref', '--verify', '--quiet', '--end-of-options', `refs/heads/${name}`]);
    return { branch: name, ambiguous: [] };
  } catch {
    // not a local branch: a commit may still be the tip of one
  }
  const oid = revParse(repo, ref);
  const tips = branchesAt(repo, oid);
  if (tips.length === 1) {
    return { branch: tips[0], ambiguous: [] };
  }
  const current = branchName(repo);
  if (tips.length > 1 && current && tips.includes(current) && revParse(repo, 'HEAD') === oid) {
    return { branch: current, ambiguous: [] };
  }
  return { branch: null, ambiguous: tips };
}

export function branchName(repo: string): string | null {
  try {
    return runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim();
  } catch {
    return null;
  }
}

/**
 * A checkout's HEAD commit and its branch (null when HEAD is detached): what an author's finish reads to say what it made. Null when
 * git cannot say (not a checkout, gone, or slower than `timeoutMs`): the caller then goes on with what it was told.
 */
export function worktreeFacts(
  dir: string,
  timeoutMs = 3000,
): { head: string; branch: string | null } | null {
  try {
    const head = runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
      quiet: true,
      timeoutMs,
    }).trim();
    if (!head) {
      return null;
    }
    let branch: string | null = null;
    try {
      branch =
        runGit(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
          quiet: true,
          timeoutMs,
        }).trim() || null;
    } catch {
      // detached
    }
    return { head, branch };
  } catch {
    return null;
  }
}

/**
 * The diff between two commits, as `git diff base head` prints it (renames found, no colour, no external diff tools).
 * `ignoreWhitespace` adds -w (--ignore-all-space), GitHub's "Hide whitespace": a file whose only changes are whitespace drops out.
 */
export const diffText = (
  repo: string,
  baseOid: string,
  headOid: string,
  { ignoreWhitespace = false } = {},
): string =>
  runGit(repo, [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--find-renames',
    // the a/ and b/ the story parser needs, whatever diff.noprefix or diff.srcPrefix say
    '--src-prefix=a/',
    '--dst-prefix=b/',
    ...(ignoreWhitespace ? ['--ignore-all-space'] : []),
    '--end-of-options',
    baseOid,
    headOid,
  ]);

/** The first git that has `merge-tree --write-tree --merge-base` (2.40). */
const INTERDIFF_GIT = { major: 2, minor: 40 };

/** Why this git can't replay a change with merge-tree, or null when it can (or its version can't be read). */
function interdiffGitProblem(versionText: string | null): string | null {
  const found = /(\d+)\.(\d+)/.exec(versionText ?? '');
  if (!found) {
    return null;
  }
  const [major, minor] = [Number(found[1]), Number(found[2])];
  if (
    major > INTERDIFF_GIT.major ||
    (major === INTERDIFF_GIT.major && minor >= INTERDIFF_GIT.minor)
  ) {
    return null;
  }
  return `this git is ${major}.${minor}, and comparing a branch's own change needs git ${INTERDIFF_GIT.major}.${INTERDIFF_GIT.minor} or newer (merge-tree --merge-base)`;
}

const TREE_OID = /^[0-9a-f]{40,64}$/;

/**
 * What a branch's own change did between two of its ranges: the old branch change replayed onto the new base
 * (`git merge-tree --write-tree --merge-base`, git 2.40), diffed against the new head, so the commits main gained cancel
 * out. Answers `{ reason }` instead of text when it can't: git is older than 2.40 (the reason names its version), the replay
 * conflicts, or git failed (a commit it lacks). `gitVersion` is for a test to say which git it is.
 */
export function interdiffText(
  repo: string,
  then: { base: string; head: string },
  now: { base: string; head: string },
  gitVersion: () => string | null = gitVersionText,
): { text: string } | { reason: string } {
  const tooOld = interdiffGitProblem(gitVersion());
  if (tooOld) {
    return { reason: tooOld };
  }
  const args = ['merge-tree', '--write-tree', `--merge-base=${then.base}`, now.base, then.head];
  try {
    const tree = runGit(repo, args, { quiet: true }).split('\n')[0].trim();
    return TREE_OID.test(tree)
      ? { text: diffText(repo, tree, now.head) }
      : { reason: 'git gave no result for the replay of the branch change' };
  } catch (error) {
    // exit 1 is a conflict, and git still prints the tree it wrote first
    const out = String((error as { stdout?: unknown }).stdout ?? '');
    return TREE_OID.test(out.split('\n')[0].trim())
      ? {
          reason:
            'the branch no longer applies cleanly onto its new base, so its own change cannot be separated from main',
        }
      : { reason: 'git could not compare the two heads' };
  }
}

/** What `blobText` says when it does not answer with the text. */
export type BlobRefusal = 'gone' | 'binary' | 'too-large';

/**
 * The text of a file at a commit (`git show <oid>:<rel>`), or why there is none: `gone` (no such path at that commit, or
 * it is a folder or a submodule, not a blob), `too-large` (over `maxBytes`) or `binary` (a NUL byte). `rel` is passed as
 * part of one `<oid>:<rel>` argument to git (no shell), and the caller has already checked both: the oid is a full sha
 * and the path one of the story's diff files.
 */
export function blobText(
  repo: string,
  oid: string,
  rel: string,
  maxBytes: number,
): { text: string } | { refused: BlobRefusal } {
  const spec = `${oid}:${rel}`;
  let size;
  try {
    if (
      runGit(repo, ['cat-file', '-t', '--end-of-options', spec], { quiet: true }).trim() !== 'blob'
    ) {
      return { refused: 'gone' };
    }
    size = Number(runGit(repo, ['cat-file', '-s', '--end-of-options', spec], { quiet: true }));
  } catch {
    return { refused: 'gone' };
  }
  if (!(size <= maxBytes)) {
    return { refused: 'too-large' };
  }
  let text;
  try {
    text = runGit(repo, ['cat-file', 'blob', '--end-of-options', spec], { quiet: true });
  } catch {
    return { refused: 'gone' };
  }
  return text.includes('\0') ? { refused: 'binary' } : { text };
}

const LOG_FORMAT = '--format=%H%x09%cI%x09%s';

/** The commits in `git log --format=%H%x09%cI%x09%s` output (LOG_FORMAT), one per line; none for blank output. */
export function parseCommitLog(text: string): LocalCommit[] {
  const trimmed = text.trim();
  return trimmed
    ? trimmed.split('\n').map((line) => {
        const [sha, committedAt, subject] = line.split('\t');
        return { sha, at: committedAt, subject };
      })
    : [];
}

export const commitsBetween = (repo: string, baseOid: string, headOid: string): LocalCommit[] =>
  parseCommitLog(runGit(repo, ['log', LOG_FORMAT, '--end-of-options', `${baseOid}..${headOid}`]));

/**
 * What each commit of `base..head` changed on its own, oldest first: `git diff -M -U0 <parent> <sha>` as text (renames
 * found, no context lines, so each hunk holds exactly the lines the commit touched). A commit git can't diff (a root
 * commit) is left out. null when the range has a merge commit: a merge from the base moves the base's coordinates under
 * the branch's commits, so who made a line cannot be told.
 */
export function commitDiffTexts(
  repo: string,
  baseOid: string,
  headOid: string,
): { sha: string; text: string }[] | null {
  if (runGit(repo, ['rev-list', '--merges', '--end-of-options', `${baseOid}..${headOid}`]).trim()) {
    return null;
  }
  const out: { sha: string; text: string }[] = [];
  for (const commit of commitsBetween(repo, baseOid, headOid).reverse()) {
    try {
      out.push({
        sha: commit.sha,
        text: runGit(repo, [
          '-c',
          'core.quotePath=false',
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--find-renames',
          '--unified=0',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          '--end-of-options',
          `${commit.sha}^`,
          commit.sha,
        ]),
      });
    } catch {
      // no parent to diff against
    }
  }
  return out;
}

/**
 * The commits `git log` lists for a range (as `[a..b]`, or `[head, '--not', '--remotes=origin']`); none when git fails.
 * The two options are the only ones allowed: any other entry starting with `-` is refused (none, no git call).
 */
export function commitLog(repo: string, range: string[]): LocalCommit[] {
  if (
    range.some((part) => part.startsWith('-') && part !== '--not' && part !== '--remotes=origin')
  ) {
    return [];
  }
  try {
    return parseCommitLog(runGit(repo, ['log', LOG_FORMAT, ...range]));
  } catch {
    return [];
  }
}

/** commitLog without blocking the bridge: the commits of one range string, none when git exits non-zero. */
export async function commitLogAsync(repo: string, range: string): Promise<LocalCommit[]> {
  const log = await runGitAsync(repo, ['log', LOG_FORMAT, '--end-of-options', range]);
  return log.code === 0 ? parseCommitLog(log.stdout) : [];
}

/** Whether `ancestor` is the same commit as `descendant` or behind it (false when git can't say, a missing ref included). */
export function isAncestor(repo: string, ancestor: string, descendant: string): boolean {
  try {
    runGit(repo, ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

/** The changed lines of `base..head` per file (the `+` and `-` lines of a no-context diff). */
function changedLines(repo: string, base: string, head: string): Map<string, string[]> {
  const files = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of runGit(repo, [
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    '--end-of-options',
    base,
    head,
  ]).split('\n')) {
    if (line.startsWith('diff --git ')) {
      lines = [];
      files.set(line, lines);
    } else if (/^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line)) {
      lines?.push(line);
    }
  }
  return files;
}

/** How many of `lines` are not in `other` (as a multiset). */
function missingFrom(lines: string[], other: string[]): number {
  const left = new Map<string, number>();
  for (const line of other) {
    left.set(line, (left.get(line) ?? 0) + 1);
  }
  let missing = 0;
  for (const line of lines) {
    const count = left.get(line) ?? 0;
    if (count) {
      left.set(line, count - 1);
    } else {
      missing += 1;
    }
  }
  return missing;
}

/**
 * What a change is beyond another: the files whose changed lines differ between `oldBase..oldHead` and `newBase..newHead`,
 * the lines the new change adds that the old lacks (`added`) and the old change's lines it dropped (`deleted`). Each change is
 * read over its own base, so what the base gained between them is not counted. Zeros when git can't say.
 */
export function changeDelta(
  repo: string,
  old: { base: string; head: string },
  now: { base: string; head: string },
): { files: number; added: number; deleted: number } {
  const delta = { files: 0, added: 0, deleted: 0 };
  try {
    const before = changedLines(repo, old.base, old.head);
    const after = changedLines(repo, now.base, now.head);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(key) ?? [];
      const later = after.get(key) ?? [];
      const added = missingFrom(later, was);
      const deleted = missingFrom(was, later);
      if (added || deleted) {
        delta.files += 1;
        delta.added += added;
        delta.deleted += deleted;
      }
    }
  } catch {
    return { files: 0, added: 0, deleted: 0 };
  }
  return delta;
}

/** Whether main (`upstream`) has every commit of `head` as a cherry-pick or the commit itself (`git cherry` shows no `+` line); false when git can't say. */
export function isCherryPicked(repo: string, upstream: string, head: string): boolean {
  try {
    const lines = runGit(repo, ['cherry', '--end-of-options', upstream, head]).split('\n');
    return !lines.some((line) => line.startsWith('+'));
  } catch {
    return false;
  }
}

/** isAncestor without blocking the bridge, with runGitAsync's 20 s limit unless told another. */
export async function isAncestorAsync(
  repo: string,
  ancestor: string,
  descendant: string,
  timeout?: number,
): Promise<boolean> {
  const checked = await runGitAsync(
    repo,
    ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant],
    { timeout },
  );
  return checked.code === 0;
}

/**
 * The patch-id (`git patch-id --stable`) of what a tip changes against the first of `bases` it shares history with: the diff
 * from their merge-base to the tip. Equal for a tip and a copy of it rebased onto a moved base, whatever the shas. Null when
 * no base resolves, the diff is empty (landed in its base) or git fails.
 */
export async function branchPatchIdAsync(
  repo: string,
  tip: string,
  bases: string[],
  timeout?: number,
): Promise<string | null> {
  for (const base of bases) {
    const found = await runGitAsync(repo, ['merge-base', '--end-of-options', base, tip], {
      timeout,
    });
    const fork = found.stdout.trim();
    if (found.code !== 0 || !fork) {
      continue;
    }
    const diff = await runGitAsync(
      repo,
      ['diff', '--no-color', '--no-ext-diff', '--end-of-options', fork, tip],
      { timeout },
    );
    if (diff.code !== 0 || !diff.stdout.trim()) {
      return null;
    }
    return new Promise((resolve) => {
      const child = execFile(
        'git',
        ['-C', repo, 'patch-id', '--stable'],
        { timeout, maxBuffer: 1024 * 1024 },
        (err, stdout) => resolve(err ? null : stdout.trim().split(/\s+/)[0] || null),
      );
      child.stdin?.end(diff.stdout);
    });
  }
  return null;
}

/**
 * Whether a branch has moved past `told`: its tip `tip` is a commit on top of it, or the branch's own change (against
 * `bases`, the default branch's refs, the local one first so a lagging origin one cannot widen the diff) is not the one `told` made, as after an amend. The same change on a moved base (a
 * pure rebase) has not moved, and neither has the same tip. This is the meaning of `localFreshness`'s "new commit, an amend, a
 * rebase that changed a patch" without its diff compare. Null when git cannot say.
 */
export async function branchMovedPastAsync(
  repo: string,
  told: string,
  tip: string,
  bases: string[],
  timeout?: number,
): Promise<boolean | null> {
  if (told === tip) {
    return false;
  }
  if (await isAncestorAsync(repo, told, tip, timeout)) {
    return true;
  }
  const [was, now] = await Promise.all([
    branchPatchIdAsync(repo, told, bases, timeout),
    branchPatchIdAsync(repo, tip, bases, timeout),
  ]);
  return was && now ? was !== now : null;
}

/**
 * origin's copy of a branch, asked of origin itself (no fetch): its sha, or null when origin has no such branch. `ok` is
 * false, with git's first line of complaint, when origin can't be reached.
 */
export async function remoteBranchSha(
  repo: string,
  branch: string,
  timeout?: number,
): Promise<{ ok: true; sha: string | null } | { ok: false; error: string }> {
  const listed = await runGitAsync(
    repo,
    ['ls-remote', '--heads', '--end-of-options', 'origin', `refs/heads/${branch}`],
    {
      timeout,
    },
  );
  if (listed.code !== 0) {
    return { ok: false, error: listed.stderr.trim().split('\n')[0] || 'git ls-remote failed' };
  }
  return { ok: true, sha: listed.stdout.trim().split(/\s+/)[0] || null };
}

/** The branch names origin has, asked of origin itself (no fetch): `ok` is false, with git's first line of complaint, when origin can't be reached. */
export async function remoteBranchNames(
  repo: string,
  timeout?: number,
): Promise<{ ok: true; names: Set<string> } | { ok: false; error: string }> {
  const listed = await runGitAsync(repo, ['ls-remote', '--heads', '--end-of-options', 'origin'], {
    timeout,
  });
  if (listed.code !== 0) {
    return { ok: false, error: listed.stderr.trim().split('\n')[0] || 'git ls-remote failed' };
  }
  const names = listed.stdout.split('\n').flatMap((line) => line.split('\trefs/heads/')[1] ?? []);
  return { ok: true, names: new Set(names) };
}

/** branchName without blocking the bridge: the current branch, null when HEAD is detached or the folder isn't a repo. */
export async function branchNameAsync(repo: string, timeout?: number): Promise<string | null> {
  const out = await runGitAsync(repo, ['symbolic-ref', '--short', 'HEAD'], { timeout });
  return out.code === 0 && out.stdout.trim() ? out.stdout.trim() : null;
}

/** A git call in a checkout: what runGitAsync is, and what a caller with its own runner passes instead. */
export type GitAsync = (
  repo: string,
  args: string[],
) => Promise<{ code: number | null; stdout: string }>;

/** A repo's default branch and the full ref that holds it: `refs/remotes/origin/<name>` or, for a repo with no such origin branch, `refs/heads/<name>`. */
export interface DefaultBranch {
  name: string;
  ref: string;
}

const originRef = (name: string): string => `refs/remotes/origin/${name}`;
const headRef = (name: string): string => `refs/heads/${name}`;

/** Whether a ref is origin's copy of a branch (see originRef). */
export const isOriginRef = (ref: string): boolean => ref.startsWith('refs/remotes/origin/');

/**
 * The refs a comparison against the default branch reads: the local head first (a lagging origin one cannot widen a diff;
 * here local main runs ahead of origin's), then the resolved ref, once when they are the same.
 */
export const defaultBranchBases = (found: DefaultBranch): string[] => [
  ...new Set([headRef(found.name), found.ref]),
];

/** The refs to look for, in order: every name's origin ref, then every name's local one. `init` is git's `init.defaultBranch`. */
const defaultBranchRefs = (init: string): DefaultBranch[] => {
  const names = defaultBranchCandidates(init || null);
  return [
    ...names.map((name) => ({ name, ref: originRef(name) })),
    ...names.map((name) => ({ name, ref: headRef(name) })),
  ];
};

const nameOfOriginHead = (out: string): string => out.trim().replace(/^origin\//, '');

/**
 * The one default-branch resolver: refs/remotes/origin/HEAD, else git's `init.defaultBranch`, else main or master, the
 * first that exists as an origin ref, then as a local branch; null when none. `ref` is the ref found, so a caller that
 * reads the branch never builds an origin ref that is not there.
 */
export function defaultBranchRefOf(repo: string): DefaultBranch | null {
  try {
    const named = nameOfOriginHead(
      runGit(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    );
    if (named && revParse(repo, originRef(named))) {
      return { name: named, ref: originRef(named) };
    }
  } catch {
    /* origin/HEAD isn't set, or names a branch that is gone: look for the usual names */
  }
  let init = '';
  try {
    init = runGit(repo, ['config', '--get', 'init.defaultBranch'], { quiet: true }).trim();
  } catch {
    /* none configured */
  }
  return (
    defaultBranchRefs(init).find(({ ref }) => {
      try {
        return !!revParse(repo, ref);
      } catch {
        return false; // not there
      }
    }) ?? null
  );
}

/** The default branch's name (see defaultBranchRefOf), or null. */
export const defaultBranchOf = (repo: string): string | null =>
  defaultBranchRefOf(repo)?.name ?? null;

const refExists = async (repo: string, ref: string, run: GitAsync): Promise<boolean> => {
  const out = await run(repo, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${ref}^{commit}`,
  ]);
  return out.code === 0 && !!out.stdout.trim();
};

/**
 * defaultBranchRefOf without blocking the bridge: the same answer through runGitAsync. The board's watcher asks this for every
 * local story's checkout each window, which as `spawnSync` held the event loop for seconds (a build's collectWorks).
 */
export async function defaultBranchRefOfAsync(
  repo: string,
  run: GitAsync = runGitAsync,
): Promise<DefaultBranch | null> {
  const head = await run(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const named = head.code === 0 ? nameOfOriginHead(head.stdout) : '';
  if (named && (await refExists(repo, originRef(named), run))) {
    return { name: named, ref: originRef(named) };
  }
  const configured = await run(repo, ['config', '--get', 'init.defaultBranch']);
  for (const found of defaultBranchRefs(configured.code === 0 ? configured.stdout.trim() : '')) {
    if (await refExists(repo, found.ref, run)) {
      return found;
    }
  }
  return null;
}

/** defaultBranchOf through runGitAsync, or through the `run` given (the board scanner's own runner, with its flags and timeout). */
export async function defaultBranchOfAsync(
  repo: string,
  run: GitAsync = runGitAsync,
): Promise<string | null> {
  return (await defaultBranchRefOfAsync(repo, run))?.name ?? null;
}

/** The URL of the checkout's `origin` remote (throws when there is none). */
export const remoteUrl = (dir: string): string =>
  runGit(dir, ['remote', 'get-url', 'origin'], { quiet: true });

/**
 * The full sha of a commit the checkout has (a short sha, a ref), or null when it is not one of this repo's. With
 * `timeoutMs` a git that takes longer is killed and counts as null.
 */
export function commitOf(repo: string, ref: string, timeoutMs?: number): string | null {
  try {
    return (
      runGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], {
        quiet: true,
        timeoutMs,
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * `commitOf` without blocking the bridge: the commit a ref names (null when git has no such ref), and whether git was
 * killed for running past the timeout (then the null says nothing about the ref).
 */
export async function commitOfAsync(
  repo: string,
  ref: string,
  timeout = 3000,
): Promise<{ tip: string | null; killed: boolean }> {
  const out = await runGitAsync(
    repo,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
    { timeout },
  );
  return {
    tip: out.code === 0 ? out.stdout.trim() || null : null,
    killed: out.killed === true,
  };
}

/** What git says of a ref: its commit, `missing` only for git's own answer (exit 1 of `rev-parse --verify --quiet`), `failed` for anything else (a kill, a spawn failure, exit 128). */
export type RefState = { state: 'tip'; oid: string } | { state: 'missing' | 'failed' };

export async function refStateAsync(repo: string, ref: string, timeout = 3000): Promise<RefState> {
  const out = await runGitAsync(
    repo,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
    { timeout },
  );
  if (out.killed) {
    return { state: 'failed' };
  }
  if (out.code === 0) {
    const oid = out.stdout.trim();
    return oid ? { state: 'tip', oid } : { state: 'failed' };
  }
  return { state: out.code === 1 ? 'missing' : 'failed' };
}

/** The newest reflog entry of a ref: the commit it set and git's message for it (`update by push` after a push, `fetch ...` after a fetch). `entry` is null when the ref has no reflog; `failed` when git could not say. */
export async function newestReflogAsync(
  repo: string,
  ref: string,
  timeout = 3000,
): Promise<{ entry: { oid: string; message: string } | null; failed: boolean }> {
  const out = await runGitAsync(
    repo,
    ['log', '-g', '-1', '--format=%H%x09%gs', '--end-of-options', ref],
    { timeout },
  );
  if (out.killed || out.code !== 0) {
    return { entry: null, failed: true };
  }
  const [oid, message] = out.stdout.trim().split('\t');
  return { entry: oid ? { oid, message: message ?? '' } : null, failed: false };
}

/** `git` run to completion with its exit code, or null when it was killed or did not start. */
function gitCode(repo: string, args: string[]): { code: number; stdout: string } | null {
  const done = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 20000 });
  return done.status === null ? null : { code: done.status, stdout: done.stdout };
}

/** Whether `ancestor` is behind `descendant` as git answers it (exit 0 or 1); null for any other failure. */
function ancestryOf(repo: string, ancestor: string, descendant: string): boolean | null {
  const done = gitCode(repo, [
    'merge-base',
    '--is-ancestor',
    '--end-of-options',
    ancestor,
    descendant,
  ]);
  return done && done.code <= 1 ? done.code === 0 : null;
}

/** `tip` is `approved` plus only merges of the default branch: `plain`; anything else `not`; git trouble `unknown`. */
export type MergeChain = 'plain' | 'not' | 'unknown';

/**
 * Every commit from `approved` to `tip` along first parents must be a two-parent merge whose second parent is in one of
 * `bases` (the default branch, local or origin's) and whose tree is exactly what `git merge-tree --write-tree` gives for its
 * parents with no conflict. An octopus merge, a conflict, a git without `--write-tree` or a commit of its own is `not`.
 */
export function mergeChainOf(
  repo: string,
  approved: string,
  tip: string,
  bases: string[],
): MergeChain {
  const listed = gitCode(repo, ['rev-list', '--first-parent', '--parents', `${approved}..${tip}`]);
  if (!listed || listed.code !== 0) {
    return 'unknown';
  }
  const rows = listed.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '));
  if (!rows.length) {
    return 'not';
  }
  let seen: MergeChain = 'plain';
  for (const [index, [commit, ...parents]] of rows.entries()) {
    const below = index + 1 < rows.length ? rows[index + 1][0] : approved;
    if (parents.length !== 2 || parents[0] !== below) {
      return 'not';
    }
    const one = plainMergeOf(repo, commit, parents as [string, string], bases);
    if (one === 'not') {
      return 'not';
    }
    if (one === 'unknown') {
      seen = 'unknown';
    }
  }
  return seen;
}

function plainMergeOf(
  repo: string,
  commit: string,
  parents: [string, string],
  bases: string[],
): MergeChain {
  const inBase = bases.map((base) => ancestryOf(repo, parents[1], base));
  if (!inBase.includes(true)) {
    return inBase.includes(null) ? 'unknown' : 'not';
  }
  return mergedTreeMatches(repo, commit, parents);
}

/** Whether `commit`'s tree is exactly what a clean `git merge-tree --write-tree` of its parents gives (a conflict is `not`, as is a git too old for the option). */
function mergedTreeMatches(repo: string, commit: string, parents: [string, string]): MergeChain {
  const merged = gitCode(repo, [
    'merge-tree',
    '--write-tree',
    '--no-messages',
    '--end-of-options',
    ...parents,
  ]);
  if (!merged || (merged.code !== 0 && merged.code !== 1 && merged.code !== 129)) {
    return 'unknown';
  }
  if (merged.code !== 0) {
    return 'not';
  }
  const own = gitCode(repo, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    `${commit}^{tree}`,
  ]);
  if (!own || own.code !== 0) {
    return 'unknown';
  }
  return merged.stdout.split('\n')[0].trim() === own.stdout.trim() ? 'plain' : 'not';
}

/** When a commit was committed (its committer date), or null when the checkout has no such commit. */
export function commitTime(repo: string, ref: string): Date | null {
  try {
    const stamp = runGit(repo, ['log', '-1', '--format=%cI', '--end-of-options', ref], {
      quiet: true,
    }).trim();
    return stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp) : null;
  } catch {
    return null;
  }
}

/** The commits reachable from `until` and not from `since`, as `git rev-list since..until` lists them (merges left out when asked). */
export function commitsInRange(
  repo: string,
  since: string,
  until: string,
  { merges = true } = {},
): string[] {
  return runGit(repo, [
    'rev-list',
    ...(merges ? [] : ['--no-merges']),
    '--end-of-options',
    `${since}..${until}`,
  ])
    .split('\n')
    .filter(Boolean);
}

/**
 * A commit's author, author date and message, which a cherry-pick keeps: equal for a commit and its pick, whatever the
 * patch looks like after a conflict-free but context-changing pick. Null for a commit that cannot be read.
 */
export function authorStamp(repo: string, sha: string): string | null {
  try {
    return runGit(repo, [
      'show',
      '-s',
      '--format=%an%x00%ae%x00%at%x00%B',
      '--end-of-options',
      sha,
    ]);
  } catch {
    return null;
  }
}

/**
 * The commit's patch-id (`git patch-id --stable` of its diff against its parent): equal for two commits that make the
 * same change, whatever their sha. Null for a commit with no patch (an empty commit or a merge), so two of those are never
 * taken for the same change. `skip` names files (paths from the repo root) left out of the diff first.
 */
export function patchId(repo: string, sha: string, { skip = [] as string[] } = {}): string | null {
  const diff = runGit(repo, [
    'diff-tree',
    '--root',
    '-p',
    '--no-color',
    '--no-ext-diff',
    '--end-of-options',
    sha,
    ...(skip.length ? ['--', '.', ...skip.map((file) => `:(exclude,literal)${file}`)] : []),
  ]);
  if (!diff.trim()) {
    return null;
  }
  const out = runGit(repo, ['patch-id', '--stable'], { input: diff, quiet: true }).trim();
  return out.split(/\s+/)[0] || null;
}

/** Config text that rewrites a remote url, so a raw `url =` line may differ from what `git remote get-url` answers. */
const REWRITES_URLS = /insteadof/i;
/** A line of a config's `include`/`includeIf` section that names a file. */
const INCLUDE_PATH = /^\s*path\s*=\s*"?([^"\n]+?)"?\s*$/gm;

/** A config file's text with the files it includes (conditions not weighed: all of them), or '' when it can't be read. */
function configText(file: string, depth = 0): string {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const parts = [text];
  if (depth < 5 && /^\s*\[\s*include/im.test(text)) {
    for (const [, target] of text.matchAll(INCLUDE_PATH)) {
      const full = target.startsWith('~/')
        ? path.join(process.env.HOME ?? '', target.slice(2))
        : path.resolve(path.dirname(file), target);
      parts.push(configText(full, depth + 1));
    }
  }
  return parts.join('\n');
}

/** The user-level and system config files git reads besides a checkout's own. */
function outerConfigs(): string[] {
  const home = process.env.HOME ?? '';
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    path.join(home, '.gitconfig'),
    path.join(xdg, 'git', 'config'),
    '/etc/gitconfig',
    '/opt/homebrew/etc/gitconfig',
    '/usr/local/etc/gitconfig',
  ];
}

/**
 * A checkout's `origin` URL read from its git config file, with no git process: the config of the checkout's own `.git`
 * folder, or, for a worktree (its `.git` is a file naming a folder with a `commondir`), the main one's. Null unless the
 * answer is sure to be what `git remote get-url origin` gives: no `insteadOf` rewrite in any config file (the user's and system's, with what they include), no include in the checkout's own config, no `config.worktree` or quoted
 * value anywhere in the config chain, and a plain `[remote "origin"]` url. Null sends the caller to git itself.
 */
export function originUrlFromConfig(dir: string): string | null {
  if (Object.keys(process.env).some((key) => /^GIT_(CONFIG|DIR)/.test(key))) {
    return null;
  }
  try {
    let gitDir = path.join(dir, '.git');
    if (statSync(gitDir).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))?.[1]?.trim();
      if (!pointer) {
        return null;
      }
      gitDir = path.resolve(dir, pointer);
    }
    const common = path.join(gitDir, 'commondir');
    const shared = existsSync(common)
      ? path.resolve(gitDir, readFileSync(common, 'utf8').trim())
      : gitDir;
    if (existsSync(path.join(gitDir, 'config.worktree'))) {
      return null;
    }
    const config = readFileSync(path.join(shared, 'config'), 'utf8');
    const hasInclude = /^\s*\[\s*include/im.test(config);
    if (
      hasInclude ||
      [config, ...outerConfigs().map((file) => configText(file))].some((text) =>
        REWRITES_URLS.test(text),
      )
    ) {
      return null;
    }
    const origin = /\[remote "origin"\]([^[]*)/.exec(config)?.[1];
    if (/^\s*url\s*=\s*$/m.test(origin ?? '')) {
      return null;
    }
    const url = /^\s*url\s*=\s*([^\s"'#;\\]+)\s*$/m.exec(origin ?? '')?.[1];
    return url ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether `files` differ between two commits (`from`, `until`) in a checkout. Any git failure (a commit that is gone, a bad sha, no files to look at)
 * counts as changed, so a caller that skips work on "unchanged" never skips it by mistake.
 */
export function filesChanged(repo: string, from: string, until: string, files: string[]): boolean {
  if (!files.length) {
    return true;
  }
  try {
    runGit(repo, ['diff', '--quiet', from, until, '--', ...files], {
      quiet: true,
      timeoutMs: 20000,
    });
    return false;
  } catch {
    return true;
  }
}

/**
 * Forgets the one worktree registered at `dir` whose folder is gone (deleted without `git worktree remove`, which blocks a new
 * add at that path). Touches no other entry; does nothing when git has none there or its folder exists.
 */
export function forgetMissingWorktree(repo: string, dir: string): void {
  const entry = parseWorktreeEntries(worktreeList(repo)).find((one) => one.path === dir);
  if (entry?.prunable) {
    runGit(repo, ['worktree', 'remove', '--force', dir], { quiet: true, timeoutMs: 30000 });
  }
}

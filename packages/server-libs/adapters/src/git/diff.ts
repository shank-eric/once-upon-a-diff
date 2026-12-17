import type { LocalCommit } from '@once-upon-a-diff/contracts/types';
import { runGit, gitVersionText, runGitAsync } from './git-run.ts';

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

/** `git merge-tree --write-tree` needs git 2.40; `{ reason }` when git is older, the replay conflicts or git failed. */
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

/** `rel` goes in one `<oid>:<rel>` argument (no shell); the caller checks the oid and path. */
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

/** Null when the range has a merge commit: a merge from the base moves the base's coordinates. */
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

/** Only `--not` and `--remotes=origin` may start an entry; any other `-` entry is refused with no git call. */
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

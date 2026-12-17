import { execFile, execFileSync } from 'node:child_process';
import type { RunResult, Runner } from '../os.ts';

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

/** A git call in a checkout: what runGitAsync is, and what a caller with its own runner passes instead. */
export type GitAsync = (
  repo: string,
  args: string[],
) => Promise<{ code: number | null; stdout: string }>;

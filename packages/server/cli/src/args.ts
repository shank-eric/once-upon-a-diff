/*
 * The CLI's argument parsing: `once-upon <command> [--flag value]... [words]`.
 * A flag without a value is true; bare words go in opts._. After a bare `--` everything is a word, even `--x`.
 * `heavy` and `deploy` take only words: what follows its name is another program's command line.
 */
import type { CliOpts } from './types.ts';

/** Flags that never take a value, so a bare word after one stays a word. */
const BOOLEAN_FLAGS = new Set([
  'dry-run',
  'off',
  'final',
  'self',
  'resume',
  'plan',
  'no-commit',
  'fan-out',
  'deploy-fix',
  'conflict-fix',
  'rebase',
  'general',
  'look',
  'json',
  'fix',
  'undo-story-cards',
  'story-cards',
  'undo-pr-story-cards',
  'pr-story-cards',
  'cardless',
  'attach',
  'write',
  'undo',
  'keep',
  'with-key',
  'uninstall',
  'if-due',
  'force',
  'show',
  'rewrite-paths',
  'no-rewrite-paths',
]);

function takesValue(key: string, next: string | undefined): next is string {
  return !BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('--');
}

export function parseArgs(argv: string[]): { command: string | undefined; opts: CliOpts } {
  const [command, ...rest] = argv;
  const opts: CliOpts = {};
  // `heavy NAME COMMAND...` and `deploy NAME COMMAND...`: every word after the command is a word, so the command's own flags (`yarn lint --fix`) stay its own
  if (command === 'heavy' || command === 'deploy') {
    return { command, opts: { _: rest } };
  }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--') {
      (opts._ ||= []).push(...rest.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      (opts._ ||= []).push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (takesValue(key, next)) {
      opts[key] = next;
      i++;
    } else {
      opts[key] = true;
    }
  }
  return { command, opts };
}

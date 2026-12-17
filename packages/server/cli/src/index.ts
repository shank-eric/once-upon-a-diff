/*
 * The once-upon CLI: one table of commands, each with its usage lines, so
 * the help text and the commands can't drift apart. bin/once-upon.ts runs
 * main().
 */
import { homeDir, loadConfig, readConfig } from '@once-upon-a-diff/foundation/settings';
import { parseArgs } from './args.ts';
import { err } from './output.ts';
import { readText, withRunContext } from './run-context.ts';
import { resolveLongText } from './options.ts';
import { bridgeCommands } from './commands/bridge.ts';
import { configCommands } from './commands/config.ts';
import { backupCommands } from './commands/backup.ts';
import { storyCommands } from './commands/stories.ts';
import { storyVerbCommands } from './commands/story-verbs.ts';
import { inboxCommands } from './commands/inbox.ts';
import { draftCommands } from './commands/drafts.ts';
import { buildCommands } from './commands/builds.ts';
import { sinceCommands } from './commands/since.ts';
import { checkCommands } from './commands/checks.ts';
import { fixCommands } from './commands/fixes.ts';
import { pullRequestCommands } from './commands/pull-request.ts';
import { backlogCommands } from './commands/backlog/index.ts';
import { agentCommands } from './commands/agent/index.ts';
import { dispatchCommands } from './commands/dispatch.ts';
import { cardCommands } from './commands/card.ts';
import { repoCommands } from './commands/repo.ts';
import { beatCommands } from './commands/beat.ts';
import { hookCommands } from './commands/hooks.ts';
import { heavyCommands } from './commands/heavy.ts';
import { editorCommands } from './commands/editor.ts';
import { approveCommands } from './commands/approve.ts';
import { approvalCommands } from './commands/approval.ts';
import { usageCommands } from './commands/usage.ts';
import { launchAgentCommands } from './commands/launch-agent.ts';
import { commandLabel, noteCommand } from '@once-upon-a-diff/usage/cli-log';
import type { Command } from './types.ts';

const COMMANDS = new Map<string, Command>(
  [
    ...bridgeCommands,
    ...configCommands,
    ...backupCommands,
    ...storyCommands,
    ...storyVerbCommands,
    ...inboxCommands,
    ...draftCommands,
    ...buildCommands,
    ...sinceCommands,
    ...checkCommands,
    ...fixCommands,
    ...pullRequestCommands,
    ...backlogCommands,
    ...agentCommands,
    ...dispatchCommands,
    ...cardCommands,
    ...repoCommands,
    ...beatCommands,
    ...heavyCommands,
    ...hookCommands,
    ...editorCommands,
    ...approveCommands,
    ...approvalCommands,
    ...usageCommands,
    ...launchAgentCommands,
  ].map((command) => [command.name, command]),
);

/** The order the help lists them in. */
const HELP_ORDER = [
  'serve',
  'setup',
  'token',
  'install-hooks',
  'install-launch-agent',
  'config',
  'list',
  'local',
  'bind',
  'page',
  'story',
  'backlog',
  'agent',
  'dispatch',
  'handback',
  'card',
  'repo',
  'beat',
  'heavy',
  'deploy',
  'editor',
  'approve',
  'approval',
  'publish',
  'pr-draft',
  'inbox',
  'wait',
  'comment',
  'drafts',
  'doctor',
  'stories',
  'compact',
  'backup',
  'restore',
  'builds',
  'since',
  'update',
  'done',
  'ask',
  'asking',
  'answer',
  'notes',
  'working',
  'fixed',
  'usage',
];

/** Every command the table has, and the help's order, so a test can check they match. */
export const commandNames = () => ({ table: [...COMMANDS.keys()], help: [...HELP_ORDER] });

/** The help text: every command's usage, then where the settings live. */
export function usageText() {
  const lines = HELP_ORDER.flatMap((name) => (COMMANDS.get(name) as Command).usage);
  return [
    'once-upon: the Once Upon a Diff bridge and its helpers.',
    '',
    ...lines,
    '',
    'Long text (--note, --outcome, --task, --title, --text, --check) goes in a file or on stdin, never in one long argument:',
    '--note-file PATH reads a file, --note - reads stdin (the same for the other five). Short values stay inline.',
    '',
    'ONCE_UPON_HOME moves ~/.once-upon. Personal settings (display name, time zone, checkout folders,',
    'opener, gh token handling) are optional keys in its config.json: see readSettings in foundation/src/settings.ts.',
    ' ',
  ].join('\n');
}

/** One command line: the body `main` and `runCommand` share. A failure is `once-upon: message` on stderr and exit code 1. */
async function execute(argv: string[]): Promise<void> {
  try {
    const { command, opts } = parseArgs(argv);
    const entry = COMMANDS.get(command as string);
    // the usage log names a command only when the table has it (else `unknown`), and a verb only when the command lists it
    noteCommand(
      homeDir(),
      commandLabel(command, new Set(COMMANDS.keys()), entry?.subs, opts._?.[0]),
    );
    if (!entry) {
      err(usageText() + '\n');
      process.exitCode = 1;
      return;
    }
    const home = homeDir();
    await entry.run(
      home,
      entry.needsConfig ? loadConfig(home) : readConfig(home),
      resolveLongText(opts, readText),
    );
  } catch (failure) {
    err(`once-upon: ${(failure as Error).message}\n`);
    process.exitCode = 1;
  }
}

export function main(argv: string[]): void {
  void execute(argv);
}

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `once-upon <argv>` in this process for a test: `home` is ONCE_UPON_HOME, `env` more variables, `stdin` what `-` reads. Runs one at a time. */
export async function runCommand(
  argv: string[],
  options: { home: string; env?: Record<string, string>; cwd?: string; stdin?: string },
): Promise<CommandResult> {
  const turn = queue.then(() => runOnce(argv, options));
  queue = turn.then(
    () => undefined,
    () => undefined,
  );
  return turn;
}

let queue: Promise<void> = Promise.resolve();

async function runOnce(
  argv: string[],
  options: { home: string; env?: Record<string, string>; cwd?: string; stdin?: string },
): Promise<CommandResult> {
  const result: CommandResult = { code: 0, stdout: '', stderr: '' };
  const settings = { ONCE_UPON_HOME: options.home, ...options.env };
  const keep = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  const keepCode = process.exitCode;
  Object.assign(process.env, settings);
  process.exitCode = undefined;
  try {
    await withRunContext(
      {
        stdout: (text) => (result.stdout += text),
        stderr: (text) => (result.stderr += text),
        cwd: options.cwd ?? process.cwd(),
        stdin: options.stdin,
      },
      () => execute(argv),
    );
    result.code = Number(process.exitCode ?? 0);
  } finally {
    for (const [key, value] of Object.entries(keep)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    process.exitCode = keepCode;
  }
  return result;
}

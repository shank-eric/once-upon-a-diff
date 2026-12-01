/** What the CLI's own tests share: the isolation env first, then the test kit's helpers and `runVerb`, which runs a verb in this process. */
import '@once-upon-a-diff/test-kit/env';
import { runCommand, type CommandResult } from '../src/index.ts';

export { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
export { claimAt, registerRuns } from '@once-upon-a-diff/state/test/helpers';
export type { AgentRun } from '@once-upon-a-diff/state/test/helpers';

/** Runs `once-upon <args>` against `home` in this process, as the bridge tests' `runCli` runs the spawned CLI: {code, stdout, stderr}. */
export const runVerb = (
  home: string,
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
  stdin?: string,
): Promise<CommandResult> =>
  runCommand(args, { home, env: { ONCE_UPON_WAIT_POLL: '0.2', ...env }, cwd, stdin });

/**
 * `once-upon doctor`: is everything connected? The Node it runs on, the config and token, the
 * bridge, a Claude session listening, and the extension. Each check prints
 * PASS, WARN or FAIL with what it found and, when it isn't passing, the fix. It writes nothing, except with `fix`
 * (`--fix`), which compacts the logs that only grow, archives what goes and keeps the latest old log (compact-logs.ts, also `once-upon compact`) and folds old reviewed.json and
 * approved.json files into review.json (convert-review-files.ts).
 */
import os from 'node:os';
import path from 'node:path';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import { openListeners } from '@once-upon-a-diff/adapters/os';
import { fetchHealth } from '@once-upon-a-diff/adapters/bridge-health';
import { gitVersionText } from '@once-upon-a-diff/adapters/git';
import { readLaunchAgentFacts, type LaunchAgentFacts } from '../../features/launch-agent/status.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { DEFAULT_ARCHIVE_DAYS } from './compact-logs.ts';
import { type Check, type Env, type Finding, lazy } from './doctor/finding.ts';
import {
  keptStoriesCheck,
  storiesHomeCheck,
  storiesCardCheck,
  readStoryFacts,
  storyCheck,
} from './doctor/story-checks.ts';
import { storiesIndexCheck } from './doctor/story-index-check.ts';
import { prStoriesCardCheck } from './doctor/pr-story-card-check.ts';
import { gitCheck, nodeCheck, windowsCheck } from './doctor/toolchain.ts';
import {
  bridgeCheck,
  extensionCheck,
  launchAgentCheck,
  proxyCheck,
  tokenCheck,
} from './doctor/bridge-checks.ts';
import {
  listenHookCheck,
  listeningCheck,
  sessionsCheck,
  statusHookCheck,
  statusLineCheck,
} from './doctor/claude-checks.ts';
import {
  backlogCheck,
  cardInvariantsCheck,
  repoCheck,
  worktreeFilesCheck,
} from './doctor/card-checks.ts';
import { logsCheck, reviewFilesCheck } from './doctor/log-checks.ts';
import { backupCheck } from './doctor/backup-checks.ts';

/** In the order they are reported. */

const CHECKS: Check[] = [
  nodeCheck,
  gitCheck,
  tokenCheck,
  bridgeCheck,
  launchAgentCheck,
  proxyCheck,
  extensionCheck,
  listeningCheck,
  sessionsCheck,
  statusHookCheck,
  listenHookCheck,
  statusLineCheck,
  backlogCheck,
  cardInvariantsCheck,
  worktreeFilesCheck,
  storyCheck,
  storiesIndexCheck,
  keptStoriesCheck,
  storiesHomeCheck,
  storiesCardCheck,
  prStoriesCardCheck,
  repoCheck,
  logsCheck,
  backupCheck,
  reviewFilesCheck,
  windowsCheck,
];

/** Prints the findings and the count of FAILs and WARNs; true when nothing FAILed. */
export function report(findings: Finding[], out: (text: string) => unknown): boolean {
  for (const result of findings) {
    out(`${result.level.padEnd(4)}  ${result.name}: ${result.detail}`);
    if (result.fix) {
      out(`      fix: ${result.fix}`);
    }
  }
  const fails = findings.filter((result) => result.level === 'FAIL').length;
  const warns = findings.filter((result) => result.level === 'WARN').length;
  out(
    `\n${fails ? `${fails} failing` : 'Nothing failing'}${warns ? `, ${warns} to look at` : ''}.`,
  );
  return fails === 0;
}

interface DoctorOptions {
  port?: number | string;
  wait?: number;
  out?: (text: string) => unknown;
  /** the Node to judge, for tests; the one running doctor by default */
  nodeVersion?: string;
  /** the `git --version` text to judge, for tests; this machine's git by default */
  gitVersion?: string | null;
  /** puma-dev's link to the bridge, and the addresses a port listens on past this machine: for tests */
  pumaDevLink?: string;
  /** the bridge's LaunchAgent as launchd and its file say it is: for tests; this Mac's by default */
  launchAgent?: () => Promise<LaunchAgentFacts>;
  proxyListeners?: (port: number) => string[];
  /** compact the logs (`--fix`), keeping the old ones; runs over `keepDays` days old go. Without it doctor writes nothing */
  fix?: boolean;
  keepDays?: number;
}

type HostFacts = Pick<
  Env,
  'nodeVersion' | 'gitVersion' | 'pumaDevLink' | 'launchAgent' | 'proxyListeners'
>;

function hostFacts({
  nodeVersion = process.versions.node,
  gitVersion = gitVersionText(),
  pumaDevLink = path.join(os.homedir(), '.puma-dev', 'once-upon'),
  launchAgent = readLaunchAgentFacts,
  proxyListeners = openListeners,
}: DoctorOptions): HostFacts {
  return { nodeVersion, gitVersion, pumaDevLink, launchAgent, proxyListeners };
}

/**
 * Runs every check; resolves true when nothing FAILed. opts.port overrides the config's.
 */
export async function doctor(
  home: string,
  cfg: Pick<Config, 'port' | 'token'>,
  options: DoctorOptions = {},
): Promise<boolean> {
  const {
    port: portOpt,
    wait = 0,
    out = (text) => process.stdout.write(text + '\n'),
    fix = false,
    keepDays = DEFAULT_ARCHIVE_DAYS,
  } = options;
  const env: Env = {
    home,
    cfg,
    port: Number(portOpt || cfg.port),
    wait,
    fetchHealth,
    ...hostFacts(options),
    fix,
    keepDays,
    items: lazy(() => new BacklogStore(home).listed()),
    agents: lazy(() => readAgents(home).agents),
    stories: lazy(() => readStoryFacts(home)),
  };
  const findings: Finding[] = [];
  for (const check of CHECKS) {
    findings.push(...(await check(env)));
  }
  return report(findings, out);
}

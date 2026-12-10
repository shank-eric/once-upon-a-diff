import type { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { readMeta } from '@once-upon-a-diff/stories/meta';
import { formatTime } from '@once-upon-a-diff/foundation/settings';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import { type LaunchAgentFacts } from '../../../features/launch-agent/status.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';

/** INFO says what doctor saw and asks nothing: it is not counted, and never fails. */
type Level = 'PASS' | 'WARN' | 'FAIL' | 'INFO';

export const firstFive = (problems: string[]): string =>
  `${problems.slice(0, 5).join('; ')}${problems.length > 5 ? '; ...' : ''}`;

export const localTime = (iso: string) => formatTime(iso);

/** One line of the report: `fix` is what to do about it, for a WARN or FAIL. */
export interface Finding {
  level: Level;
  name: string;
  detail: string;
  fix?: string | null;
}

/** What every check is given: the options doctor was called with, and the reads that more than one check shares. */
export interface Env {
  home: string;
  cfg: Pick<Config, 'port' | 'token'>;
  port: number;
  wait: number;
  fetchHealth: (
    port: number,
    token: string | undefined,
  ) => Promise<{
    status: number;
    body: { name?: string; version?: string; board_problems?: string[] } | null;
  } | null>;
  nodeVersion: string;
  gitVersion: string | null;
  pumaDevLink: string;
  launchAgent: () => Promise<LaunchAgentFacts>;
  proxyListeners: (port: number) => string[];
  fix: boolean;
  keepDays: number;
  items: () => ReturnType<BacklogStore['listed']>;
  agents: () => ReturnType<typeof readAgents>['agents'];
  stories: () => DoctorStoryFacts;
}

/** A check reports nothing, one line or several; some of them read files or ask the bridge, so they may be async. */
export type Check = (env: Env) => Finding[] | Promise<Finding[]>;

/** Reads once, when first asked: a check that is never reached reads nothing. */
export function lazy<T>(read: () => T): () => T {
  let held: { value: T } | undefined;
  return () => (held ??= { value: read() }).value;
}

/** "3 status files", "1 status file". */
export const countOf = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

/** A check on a list of problems: WARN with the first few when there are any, PASS with `clean` when there are none. */
export function lookAt(
  name: string,
  problems: string[],
  clean: string,
  { where = '', fix = null }: { where?: string; fix?: string | null } = {},
): Finding {
  if (!problems.length) {
    return { level: 'PASS', name, detail: clean };
  }
  return {
    level: 'WARN',
    name,
    detail: `${problems.length} to look at${where}: ${firstFive(problems)}`,
    fix,
  };
}

/** What the story checks and the repo check read: the stories on disk and in the index, the builds, and the ids and state keys they name. */
export interface DoctorStoryFacts {
  stories: { id: string; meta: ReturnType<typeof readMeta> }[];
  indexed: string[];
  storyIds: Set<string>;
  builds: ReturnType<Builds['all']>[string][];
  stateKeys: Set<string>;
}

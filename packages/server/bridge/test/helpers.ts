import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { OS_TMPDIR } from '@once-upon-a-diff/test-kit/tmp-root';
import { writeJson } from '@once-upon-a-diff/test-kit/files';
import { createBridge, type Bridge } from '@once-upon-a-diff/server/index';
import type {
  BranchCheck,
  PrCheck,
  RequestedCheck,
} from '@once-upon-a-diff/core/features/review/github-checks';
import { homeStoryFolders } from '@once-upon-a-diff/core/orchestration/bridge/story-index-repair';
import { indexStory, readIndex } from '@once-upon-a-diff/stories/placement';
import type { MergedCheck } from '@once-upon-a-diff/core/features/review/merged-pr';
import {
  localEntries,
  localStory,
  markStoryReviewed,
  prStories,
} from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxLocalStory, InboxStory } from '@once-upon-a-diff/contracts/types';
import type { Build } from '@once-upon-a-diff/state/queues/requests/builds';
import type { listeningOf } from '@once-upon-a-diff/state/records/listeners/listeners';

/** The story folders a test made by hand in `home` get their stories.json entries, as `doctor --fix` would give them. */
function indexByHand(home: string): void {
  for (const { id, dir } of homeStoryFolders(home)) {
    if (!readIndex(home)[id]) {
      indexStory(home, id, dir);
    }
  }
}

/** A build request as the bridge answers with it: the request and its state. */
export type BuildView = Build & { state: string };
/** POST /api/builds. */
export type BuildAnswer = { state: string; request: BuildView };
/** One PR's line in status-many's answer (catalog.ts). */
export interface PrLine {
  repo: string;
  number: number;
  state: string;
  request?: BuildView | null;
  story?: string;
  story_head?: string | null;
  current_head?: string;
  stale?: boolean | null;
  newer?: number | null;
  updating?: boolean;
  update_state?: string | null;
  update_kind?: 'update' | 'rebuild' | null;
  reads?: { read: number; total: number; next: number | null };
  unread_answers?: number;
}
/** POST /api/stories/status-many: each PR's line, and who's listening for each repo. */
export type StatusMany = {
  results: PrLine[];
  listening: Record<string, ReturnType<typeof listeningOf>>;
};

// the helpers the engine's tests share (isolation env, the test kit's helpers, claimAt) are re-exported so the tests keep importing them from here
export { CLAUDE_DIR } from '@once-upon-a-diff/test-kit/env';
export { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
export { git, localRepo } from '@once-upon-a-diff/test-kit/git';
export { githubStory } from '@once-upon-a-diff/test-kit/stories';

/** What Approve leaves behind an `approved` row: the story's meta names the head and its review record holds the approval for it (a listener hands the row over only while that counts). A story with no folder is left alone. */
export function recordApproval(inboxFile: string, story: string, head: string): void {
  const home = path.dirname(inboxFile);
  const metaFile = path.join(home, story, 'meta.json');
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  } catch {
    return;
  }
  writeFileSync(metaFile, JSON.stringify({ ...meta, head_oid: head }));
  writeJson(path.join(home, 'state', story, 'review.json'), {
    approval: { at: new Date().toISOString(), head_oid: head, base_oid: null },
  });
}
export { claimAt, registerRuns } from '@once-upon-a-diff/state/test/helpers';
export type { AgentRun } from '@once-upon-a-diff/state/test/helpers';

const BIN = fileURLToPath(new URL('../bin/once-upon.mjs', import.meta.url));

/**
 * What a test's CLI spawn gets so it starts and waits faster, neither changing what the CLI prints: Node's compile cache (a
 * folder in the OS temp dir, shared by the spawns of every test file and kept between runs: the TypeScript load is most of a
 * spawn's 0.3 s CPU), and a 0.2 s inbox poll for `wait`, which polls every 2 s in production, so a `--timeout 1` wait ends
 * at its second. A test of the production poll passes its own `ONCE_UPON_WAIT_POLL`. The usage capture is off, as in a linked worktree, so a spawn writes nothing into the home but its own work; a usage test passes `force`.
 */
export const FAST_CLI_ENV = {
  NODE_COMPILE_CACHE: path.join(OS_TMPDIR, 'once-upon-test-compile-cache'),
  ONCE_UPON_WAIT_POLL: '0.2',
  ONCE_UPON_USAGE: '0',
};

export const TOKEN = 'test-token-0123456789abcdef';

/** A bridge on a random port with the test token, and `call` for its API: the answer's JSON is T, as the test expects it. */
export async function startBridge(opts: {
  home: string;
  log?: (line: string) => void;
  checkPr?: PrCheck;
  checkBranch?: BranchCheck;
  checkRequested?: RequestedCheck;
  checkMerged?: MergedCheck;
  /** the card keeper writes stored cards from the board's builds: off here, so the tests that read the home's files see none (card-keeper.test.ts turns it on) */
  keeper?: boolean;
  now?: () => number;
  /** how often the bridge looks for a pushed story branch (0: never, as here by default) */
  pushWatchMs?: number;
}) {
  indexByHand(opts.home);
  // no test asks GitHub unless it brings its own check
  const server: Bridge = createBridge({
    token: TOKEN,
    checkPr: async () => ({ merged: false, why: null }),
    checkBranch: async () => null,
    checkRequested: async () => [],
    checkMerged: async () => null,
    keeper: false,
    ...opts,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T; text: string; headers: Headers }> => {
    const res = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  return {
    server,
    base,
    call,
    close: () => new Promise<unknown>((resolve) => server.close(resolve)),
  };
}

/** Runs the once-upon CLI against `home`, with `input` on its stdin: {code, stdout, stderr}. */
export const runCli = (
  home: string,
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
  input?: string,
): Promise<{ code: number | string | null | undefined; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    indexByHand(home);
    // a run inside a Claude session must not be that session: a wait would stop when its registry entry is missing
    const { CLAUDE_CODE_SESSION_ID: _inherited, ...inherited } = process.env;
    const child = execFile(
      process.execPath,
      [BIN, ...args],
      { env: { ...inherited, ...FAST_CLI_ENV, ONCE_UPON_HOME: home, ...env }, cwd },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
    // `input` is the run's stdin (a flag that reads `-`); the run's argv stays short, as long text must
    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });

/** startBridge's bridge, with `call` and `close`. */
export type TestBridge = Awaited<ReturnType<typeof startBridge>>;

/** The built PR stories and the local stories, read in-process as the board reads them. */
export interface StoryList {
  stories: InboxStory[];
  local_stories: InboxLocalStory[];
}

/**
 * The PR stories and local stories the bridge has, and the GitHub checks they start (kicked in the background, as a
 * board poll does).
 */
export function storyList(bridge: TestBridge): StoryList {
  const { stories, autoReview } = bridge.server;
  const everything = prStories(stories);
  const localList = localEntries(stories);
  autoReview.kick(everything, Date.now());
  autoReview.kickLocal(localList, Date.now());
  return { stories: everything, local_stories: localList.map((entry) => entry.story) };
}

/** One PR story by id, or null when the id isn't a listed one's. */
const prStory = (stories: Parameters<typeof prStories>[0], id: string) =>
  prStories(stories).find((story) => story.id === id) ?? null;

/** Marks a PR story or a local story reviewed (or not), the way the board's Mark reviewed does, and answers with the story. */
export function markReviewed(bridge: TestBridge, id: string, reviewed = true) {
  const { stories } = bridge.server;
  if (!prStory(stories, id) && !localStory(stories, id)) {
    return null;
  }
  markStoryReviewed(stories, id, { reviewed });
  return prStory(stories, id) ?? localStory(stories, id);
}

/**
 * A git on PATH that runs every command with the real git except the ones that would reach a remote or change what it
 * tracks: `push` and `branch --set-upstream-to`, which it only logs (no test runs a real push). `calls()` answers the logged
 * argument lists, and `restore()` puts PATH back.
 */
export function fakeGitPush(): { calls: () => string[][]; restore: () => void } {
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'once-upon-fake-git-'));
  const log = path.join(dir, 'calls.jsonl');
  const script = path.join(dir, 'git');
  writeFileSync(
    script,
    `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    push|--set-upstream-to=*)
      node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${log}" "$@"
      exit 0;;
  esac
done
exec "${real}" "$@"
`,
  );
  chmodSync(script, 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${dir}:${before}`;
  return {
    calls: () => {
      try {
        return readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    restore: () => {
      process.env.PATH = before;
    },
  };
}

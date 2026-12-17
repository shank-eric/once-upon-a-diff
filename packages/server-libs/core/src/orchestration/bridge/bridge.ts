import { existsSync } from 'node:fs';
import path from 'node:path';
import { readSettings, type Config } from '@once-upon-a-diff/foundation/settings';
import { writeFileAtomic, readJson } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import {
  readBridgeFile,
  removeBridgeFile,
  tokenFingerprint,
  writeBridgeFile,
} from '@once-upon-a-diff/adapters/stores/bridge-file';
import { pidAlive, portTaken } from '@once-upon-a-diff/adapters/os';
import { startDailyCompaction } from './daily-compaction.ts';
import { startDailyBackup } from './daily-backup.ts';
import { makeBridgeLog } from './bridge-log.ts';
import { restrictFile } from '@once-upon-a-diff/adapters/stores/fs/files';

// The CLI never imports the app: `startBridge` gets the app's `createBridge` from the entry point (bin/once-upon.ts).

/** What is on a port: this home's bridge, one started with another token, something else, or nothing. */
export type PortState = 'ours' | 'old-token' | 'foreign' | 'free';

/** Answered without calling it: 'ours' when bridge.json names a live process and this port, 'old-token' if only the token differs, else 'foreign'. */
export async function portState(
  home: string,
  port: number | string,
  token?: string,
): Promise<PortState> {
  const number = Number(port);
  if (!(await portTaken(number))) {
    return 'free';
  }
  const file = readBridgeFile(home);
  if (!file || file.port !== number || !pidAlive(file.pid)) {
    return 'foreign';
  }
  return token && file.token !== tokenFingerprint(token) ? 'old-token' : 'ours';
}

/** The running HTTP app, as far as the CLI needs it: an http.Server, with the stores it serves from. */
export interface RunningBridge {
  once(event: 'error' | 'close', listener: (err: Error) => void): unknown;
  listen(port: number, host: string, listening: () => void): unknown;
  stories: StoryStore;
  inbox: Inbox;
}

/** What the HTTP app is started with. */
export interface BridgeStart {
  home: string;
  token: string;
  log: (line: string) => void;
  extensionIds?: string[];
  /** how often the bridge looks for a story's branch pushed from a terminal (0: never) */
  pushWatchMs?: number;
}

let factory: ((start: BridgeStart) => RunningBridge) | null = null;

/** How often the bridge looks for a push of a story's branch. */
export const PUSH_WATCH_MS = 30_000;

/** The entry point gives the CLI the HTTP app's `createBridge` here. */
export function setBridgeFactory(create: (start: BridgeStart) => RunningBridge): void {
  factory = create;
}

/** Starts the bridge on 127.0.0.1 and resolves once it listens. */
export function serve(
  home: string,
  cfg: Config,
  opts: { port?: unknown; [flag: string]: unknown },
): Promise<RunningBridge> {
  if (!factory) {
    throw new Error('the bridge app is not set up: bin/once-upon.ts hands it to setBridgeFactory');
  }
  const port = Number(opts.port || cfg.port);
  // the bridge keeps its own log in <home>/bridge.log, for `once-upon doctor`
  const logFile = path.join(home, 'bridge.log');
  if (existsSync(logFile)) {
    restrictFile(logFile, 0o600); // an older bridge may have made it readable by others
  }
  const append = makeBridgeLog(logFile);
  const log = (line: string) => {
    process.stderr.write(`once-upon bridge: ${line}\n`);
    append(`${new Date().toISOString()} ${line}\n`);
  };
  const server = factory({
    home,
    token: cfg.token,
    log,
    extensionIds: readSettings(home).extensionIds,
    pushWatchMs: PUSH_WATCH_MS,
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      log(
        `listening on http://127.0.0.1:${port}, pid ${process.pid} (stories: ${server.stories.list().length}, inbox: ${server.inbox.file})`,
      );
      const stopCompaction = startDailyCompaction(home, log);
      server.once('close', stopCompaction);
      server.once('close', startDailyBackup(home, log));
      resolve(server);
    });
  });
}

/** The bridge announces itself in bridge.json once it listens (a CLI told apart from a foreign program by it). */
export const announceBridge = (home: string, port: number, token: string): void =>
  writeBridgeFile(home, port, token);

/** Removes bridge.json when it is this process's. */
export const retireBridge = (home: string): void => removeBridgeFile(home);

/** The last time the extension talked to the bridge, for `once-upon doctor` and the status light. */
export interface ExtensionSeen {
  at: string;
  origin: string;
}

const seenFile = (home: string) => path.join(home, 'extension-seen.json');

export const readExtensionSeen = (home: string): ExtensionSeen | null =>
  readJson<ExtensionSeen>(seenFile(home));

export const writeExtensionSeen = (home: string, seen: ExtensionSeen): void =>
  writeFileAtomic(seenFile(home), JSON.stringify(seen));

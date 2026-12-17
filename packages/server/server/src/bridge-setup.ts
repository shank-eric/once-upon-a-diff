import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type http from 'node:http';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { announceBridge, retireBridge } from '@once-upon-a-diff/core/orchestration/bridge/bridge';
import { convertReviewFiles } from '@once-upon-a-diff/core/orchestration/bridge/convert-review-files';
import { Board, STALE_BOARD_MS } from '@once-upon-a-diff/board/index';
import { SLOW_CAP, SpawnGate } from '@once-upon-a-diff/board/spawn-gate';
import { boardPageUrl, localPageUrl } from '@once-upon-a-diff/state/records/page-links/page-key';
import { UsageCounters } from '@once-upon-a-diff/usage/counters';
import { bridgeListening, onUsageExit, onUsageFlush } from '@once-upon-a-diff/usage/capture';
import { countingEnabled } from '@once-upon-a-diff/usage/enabled';
import { AutoReview } from '@once-upon-a-diff/core/features/review/github-watcher';
import { wireFollow } from '@once-upon-a-diff/core/orchestration/bridge/follow-pr';
import { CardKeeper } from '@once-upon-a-diff/core/features/cards/card-keeper';
import { backfillCards, backfillLine } from '@once-upon-a-diff/core/features/runs/service';
import {
  ghBranchCheck,
  ghPrCheck,
  ghRequestedCheck,
  type BranchCheck,
  type PrCheck,
  type RequestedCheck,
} from '@once-upon-a-diff/core/features/review/github-checks';
import { ghMergedCheck, type MergedCheck } from '@once-upon-a-diff/core/features/review/merged-pr';
import { UNPACKED_EXTENSION_ID } from '@once-upon-a-diff/foundation/settings';
import type { App } from './types.ts';
import { ROUTE_KEY } from './route-table.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION: string = JSON.parse(
  readFileSync(path.resolve(HERE, '../package.json'), 'utf8'),
).version;

/** What `createBridge` takes: the home and token, and the stand-ins the tests pass for GitHub, the clock and the card keeper. */
export interface BridgeOptions {
  home: string;
  token: string;
  log?: (line: string) => void;
  /** the extension IDs whose pages may call it (readSettings' extensionIds) */
  extensionIds?: string[];
  /** how the inbox asks GitHub whether you've reviewed a PR (the tests' stand-in) */
  checkPr?: PrCheck;
  /** how the board asks GitHub which PR a branch has (the tests' stand-in) */
  checkBranch?: BranchCheck;
  /** how the board asks GitHub which PRs wait on your review (the tests' stand-in) */
  checkRequested?: RequestedCheck;
  /** how the board asks GitHub whether a card's branch has a merged PR (the tests' stand-in; the real check by default) */
  checkMerged?: MergedCheck;
  /** how often to look for a story's branch pushed from a terminal, which approves it (0: never; the tests' bridge does not ask) */
  pushWatchMs?: number;
  /** whether the board's builds write stored cards (the card keeper, ADR-29); on by default, the tests' bridge turns it off */
  keeper?: boolean;
  /** the clock the GitHub refresh route measures its gaps and per-minute cap by (the tests' stand-in) */
  now?: () => number;
}

/**
 * Before the stores open: stories from before review.json read as not reviewed until their old reviewed.json and approved.json
 * are folded in, and the cards of runs made before stored cards (`ic_` ids) are stored before the board's first build, so the
 * card keeper never stores a second card on their branch. Stored ids only (not --cardless: that moves runs on the board, which
 * `card backfill` does by hand).
 */
export function prepareHome(home: string, keeper: boolean, log: (line: string) => void): void {
  convertReviewFiles(home);
  if (keeper) {
    try {
      const counts = backfillCards(home);
      if (counts.added) {
        log(backfillLine(counts, false));
      }
    } catch (error) {
      log(`card backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** The stores, links and counters every route is given. */
export function makeApp({
  home,
  token,
  now,
  log,
  portOf,
  parts,
}: {
  home: string;
  token: string;
  now: () => number;
  log: (line: string) => void;
  portOf: () => number;
  parts: Pick<App, 'stories' | 'inbox' | 'builds' | 'board' | 'autoReview'>;
}): App {
  const { stories, inbox, builds, board, autoReview } = parts;
  return {
    home,
    version: VERSION,
    stories,
    inbox,
    builds,
    board,
    sessions: board.sessions,
    autoReview,
    now,
    links: {
      story: (id, readOnly = false) => localPageUrl(portOf(), id, token, readOnly),
      board: (origin) => boardPageUrl(portOf(), token, origin),
    },
    log,
    statusCache: null, // PR-list lookups, kept 5s
    extensionSeen: null, // the last time the extension talked to us, for `once-upon doctor` and the status light
    usage: new UsageCounters(home, new Set(ROUTE_KEY.values()), countingEnabled(home)),
  };
}

/** Announces the bridge once it listens, and retires it and flushes the usage counts when it closes. */
export function watchLifecycle(
  server: http.Server,
  {
    home,
    token,
    app,
    board,
    unhookUsage,
  }: { home: string; token: string; app: App; board: Board; unhookUsage: () => void },
): void {
  const portOf = () => (server.address() as { port: number }).port;
  // which process is the bridge, and on which port, for `once-upon local` (bridge-file.ts)
  server.once('listening', () => {
    announceBridge(home, portOf(), token);
    bridgeListening(); // the capture advertises itself to reports only now that the port is ours
  });
  server.once('close', () => {
    retireBridge(home);
    app.usage.flush();
    unhookUsage();
    board.close().catch(() => undefined); // the looks file's last write may still land after the server is closed
  });
}

export function resolveOptions({
  home,
  token,
  log = (line) => process.stderr.write(`once-upon bridge: ${line}\n`),
  extensionIds = [UNPACKED_EXTENSION_ID],
  checkPr = ghPrCheck,
  checkBranch = ghBranchCheck,
  checkRequested = ghRequestedCheck,
  checkMerged = ghMergedCheck,
  keeper = true,
  pushWatchMs = 0,
  now = Date.now,
}: BridgeOptions) {
  return {
    home,
    token,
    log,
    extensionIds,
    checkPr,
    checkBranch,
    checkRequested,
    checkMerged,
    keeper,
    pushWatchMs,
    now,
  };
}

type Resolved = ReturnType<typeof resolveOptions>;

/** The review watcher, the builds and the board, with one pair of gates for the board's looks and scan and the review watcher's forks, so their caps are shared. */
export function makeBoard(options: Resolved, stories: StoryStore) {
  const { home, log, keeper, checkPr, checkBranch, checkRequested, checkMerged } = options;
  const spawnGate = new SpawnGate();
  const slowGate = new SpawnGate(SLOW_CAP);
  const autoReview = new AutoReview(stories, checkPr, {
    checkBranch,
    checkRequested,
    home,
    gate: spawnGate,
    slowGate,
  });
  wireFollow(autoReview, { stories, home, info: (repo, num) => autoReview.info(repo, num), log });
  const builds = new Builds(home);
  const board = new Board(home, stories, autoReview, builds, {
    checkMerged,
    log,
    spawnGate,
    slowGate,
    staleMs: STALE_BOARD_MS,
    ...(keeper ? { keeper: new CardKeeper(home, log) } : {}),
  });
  return { autoReview, builds, board };
}

export function hookUsage(app: App, board: Board): () => void {
  // a flush of the capture (a signal, a shutdown) writes the counts too
  const unhookFlush = onUsageFlush((stamp) => app.usage.flush(stamp));
  // a deploy's SIGTERM waits (capped) for the board's last looks write instead of ending the process mid-write
  const unhookExit = onUsageExit(() => board.close());
  return () => {
    unhookFlush();
    unhookExit();
  };
}

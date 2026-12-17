/** The worktrees section of the board: what the scanner has, each judged, on the card it belongs to or loose. */
import { statSync } from 'node:fs';
import path from 'node:path';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { repoKey } from '@once-upon-a-diff/terms/ids';
import { treeShipState } from '@once-upon-a-diff/terms/shipped';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { judge, workingIn } from '../worktrees/worktrees.ts';
import type { WorktreeFacts, WorktreeScanner } from '../worktrees/worktrees.ts';
import type {
  BoardAgent,
  BoardCard,
  BoardSession,
  BoardWorktree,
  BoardWorktrees,
} from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { NO_HOMES, type Homes } from './homes.ts';
import type { PrWatcher } from './pr-watcher.ts';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';

/** A path a task names as the folder it is in: itself when a folder, its folder when a file, null when it is not there. */
export function dirOf(candidate: string): string | null {
  try {
    return statSync(candidate).isDirectory() ? candidate : path.dirname(candidate);
  } catch {
    return null;
  }
}

/** What the worktrees are placed against. */
export interface WorktreeInput {
  scanner: Pick<WorktreeScanner, 'kick' | 'read'>;
  /** the checkouts the board has seen (`BuildInputs.seenCheckouts`) */
  seenCheckouts: string[];
  review: PrWatcher;
  /** the cards a worktree may be tied to: its worktrees go on `worktrees` of the card, which changes the card given */
  cards: BoardCard[];
  live: LiveSession[];
  sessionViews: Map<string, BoardSession>;
  agents: LedgerAgent[];
  keepBranches: string[];
  nowMs: number;
  /** the stored cards and where each is shown (homes.ts): a worktree a card stored goes on that card by its id */
  stored?: BacklogItem[];
  homes?: Homes;
}

type WorktreeScan = ReturnType<WorktreeInput['scanner']['read']>;

// where to look: the folders of live sessions and of registered agents (never the text of a task), and the checkouts seen
function seedsOf({ live, agents, seenCheckouts }: WorktreeInput): string[] {
  return [
    ...live.map((session) => session.cwd),
    ...agents.map((agent) => agent.cwd ?? ''),
    ...seenCheckouts,
  ].filter(Boolean);
}

function judgeAll(
  { live, sessionViews, agents, review, keepBranches, nowMs }: WorktreeInput,
  items: WorktreeFacts[],
): BoardWorktree[] {
  const sessions = live.map((session) => ({
    id: session.session,
    title: sessionViews.get(session.session)?.title ?? session.name ?? path.basename(session.cwd),
    cwd: session.cwd,
  }));
  return items.map((facts) =>
    judge(facts, {
      inUse: workingIn(facts.path, sessions, agents, facts),
      pr: prOfFacts(review, facts, nowMs),
      keepBranches,
      now: nowMs,
    }),
  );
}

// the checkout a stored card holds is on its card whatever branch it is on now (a renamed head, a detached one); a folder two
// cards stored (reused for a new branch) goes to the open card before a landed one, the newest first (the store is oldest first)
function ownCardsOf(
  stored: BacklogItem[],
  homes: Homes,
  cards: BoardCard[],
): Map<string, BoardCard[]> {
  const newestOpenFirst = [
    ...stored.filter((item) => !isClosed(item)).reverse(),
    ...stored.filter(isClosed).reverse(),
  ];
  const ownCard = new Map<string, BoardCard[]>();
  for (const item of newestOpenFirst) {
    const home = homes.byCard.get(item.id);
    if (item.worktree && home && cards.includes(home)) {
      ownCard.set(item.worktree, [...(ownCard.get(item.worktree) ?? []), home]);
    }
  }
  return ownCard;
}

const inside = (dir: string, parent: string) => dir === parent || dir.startsWith(parent + path.sep);

const isCardBranch = (card: BoardCard, tree: BoardWorktree): boolean =>
  !!card.repo &&
  !!tree.repo &&
  isFeatureBranch(tree.branch) &&
  sameRepo(card.repo, tree.repo) &&
  card.branch === tree.branch;

const cardHolds = (card: BoardCard, tree: BoardWorktree): boolean =>
  isCardBranch(card, tree) ||
  card.sessions.some((session) => inside(session.cwd, tree.path)) ||
  card.agents.some((agent) => usedBy(tree, agent)) ||
  !!card.backlog?.started?.links?.worktrees.some((linked) => linked.path === tree.path);

/** Whether a card may keep the tree it stored: not its repo's main checkout, and of the card's repo. */
const isLinkedTreeOfRepo = (card: BoardCard, tree: BoardWorktree): boolean =>
  tree.path !== tree.main && (!card.repo || !tree.repo || sameRepo(card.repo, tree.repo));

const cardOfTree = (
  tree: BoardWorktree,
  cards: BoardCard[],
  ownCard: Map<string, BoardCard[]>,
): BoardCard | undefined =>
  ownCard.get(tree.path)?.find((card) => isLinkedTreeOfRepo(card, tree)) ??
  cards.find((card) => cardHolds(card, tree));

const byRemovableThenLane = (first: BoardWorktree, second: BoardWorktree): number =>
  Number(second.removable) - Number(first.removable) ||
  repoKey(first.lane).localeCompare(repoKey(second.lane)) ||
  String(first.last_commit_at).localeCompare(String(second.last_commit_at));

/**
 * The worktrees section: what the scanner has (it is kicked here and never waited for), each judged. A worktree tied to
 * a card (its branch, a session in it, or a started backlog item that lists it) goes on that card; the rest are returned.
 */
export function worktreeSection(input: WorktreeInput): BoardWorktrees {
  const { scanner, cards, stored = [], homes = NO_HOMES } = input;
  scanner.kick(seedsOf(input));
  const scan = scanner.read();
  const judged = judgeAll(input, scan.items);
  const ownCard = ownCardsOf(stored, homes, cards);
  const loose: BoardWorktree[] = [];
  for (const tree of judged) {
    const card = cardOfTree(tree, cards, ownCard);
    if (card) {
      card.worktrees = [...(card.worktrees ?? []), tree];
    } else {
      loose.push(tree);
    }
  }
  loose.sort(byRemovableThenLane);
  return looseSummary(scan, judged.length, loose);
}

function looseSummary(scan: WorktreeScan, total: number, loose: BoardWorktree[]): BoardWorktrees {
  return {
    at: scan.finished ? new Date(scan.finished).toISOString() : null,
    scanning: scan.scanning || scan.finished === null,
    total,
    on_cards: total - loose.length,
    // the header counts what the lane lists; a worktree on a card has its own Clean up on the card
    removable: loose.filter((tree) => tree.removable).length,
    size_kb: loose.reduce((sum, tree) => sum + (tree.size_kb ?? 0), 0),
    items: loose,
    prunable: scan.prunable,
  };
}

/** Whether a card's agent is one holding the worktree: the holder's id is its key, `<sid8>:<name>`, which a card's agent carries. */
function usedBy(tree: BoardWorktree, agent: BoardAgent): boolean {
  return tree.in_use.some((using) => using.kind === 'agent' && using.id === agent.key);
}

/** What GitHub last said of the worktree's branch (asked in the background for a branch not yet in live or main). */
export function prOfFacts(
  review: PrWatcher,
  facts: WorktreeFacts,
  nowMs: number,
): BoardWorktree['pr'] {
  if (!facts.repo || !facts.branch || treeShipState(facts) === 'shipped') {
    return { number: null, state: 'unknown' };
  }
  review.kickBranch(facts.repo, facts.branch, facts.path, nowMs);
  const found = review.branchPr(facts.repo, facts.branch);
  if (found === undefined) {
    return { number: null, state: 'unknown' };
  }
  return found ? { number: found.number, state: found.state } : { number: null, state: 'none' };
}

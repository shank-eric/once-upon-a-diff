import { isAbsolute } from 'node:path';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { isMainCheckout, worktreeFacts } from '@once-upon-a-diff/adapters/git';
import { canonicalKind } from '@once-upon-a-diff/state/records/agents/events';
import type { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/index';
import { cardsOnBranch } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { RunStartInput, StartedRun } from './start-types.ts';

export const text = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;

/**
 * The checkout a run works in, when it is a checkout of the branch the run is on: that is the card's worktree. A dispatched
 * author starts in the main checkout (it makes its worktree after), so a folder on another branch is not the work's.
 */
export const worktreeOn = (cwd: string, branch: string | null): string | null =>
  branch && isAbsolute(cwd) && worktreeFacts(cwd)?.branch === branch && !isMainCheckout(cwd)
    ? cwd
    : null;

export type Item = ReturnType<BacklogStore['items']>[number];
export type Stamp = { branch: string; repo: string | null };
export type StartInput = Parameters<AgentRegistry['start']>[0];
export type Started = ReturnType<AgentRegistry['start']>;

/** What every step of a start reads: the input, as typed, and what the steps share of it. */
export interface Start {
  home: string;
  input: RunStartInput;
  warn: (line: string) => void;
  store: BacklogStore;
  lookup: ReturnType<typeof cardLookup>;
  name: string;
  card: string | null;
  role: string | null;
  kind: string | null;
  typedPr: string | null;
  typedBranch: string | null;
  sid: string;
  /** the open card on the run's branch that a critic or fixer with no --card was put on */
  joinedCard?: NonNullable<StartedRun['joined']>;
}

/** An open card with no branch yet: a start that names a branch (or a PR with one) stamps the card with it. */
export function needsBranch<T extends { closed?: unknown; branch?: unknown }>(
  item: T | null | undefined,
): item is T {
  return !!item && !item.closed && !item.branch;
}

/** A run that works on a card it did not make: a critic or fixer by role, or a critic by kind (`--kind reviewer` with no role). */
export const joinsByBranch = ({ role, kind }: Pick<Start, 'role' | 'kind'>): boolean =>
  role === 'critic' || role === 'fixer' || canonicalKind(kind) === 'critic';

/** The one open card on the branch, none, or a refusal when several are (the run names its own with --card). */
export function onlyCardOn(run: Start, repo: string | null, branch: string): Item | undefined {
  const cards = cardsOnBranch(run.store.items(), repo, branch);
  if (cards.length > 1) {
    throw new Error(
      `${cards.length} open cards are on ${branch} (${cards.map((one) => one.id).join(', ')}): pass --card ID to say which`,
    );
  }
  return cards[0];
}

export const validRepo = (repo: string | null | undefined): string | null =>
  repo && REPO_RE.test(repo) ? repo : null;

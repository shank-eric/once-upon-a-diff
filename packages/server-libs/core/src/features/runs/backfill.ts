// `cardless` moves runs on the live board (ADR-27: they keep their placement until the flip), so it is opt-in.
// A card is found and made under the backlog lock (`store.add` throws on a stored id).
import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import { DAY_MS, WEEK_DAYS } from '@once-upon-a-diff/terms/retention';
import { createHash } from 'node:crypto';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { NON_WORK_BRANCHES } from '@once-upon-a-diff/terms/default-branch';
import { BACKLOG_ID_RE, CARD_BRANCH_RE, SESSION_RE } from '@once-upon-a-diff/terms/patterns';
import { BACKLOG_NOTE_MAX } from '@once-upon-a-diff/terms/text';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { AddInput } from '@once-upon-a-diff/state/queues/backlog/index';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import { implicitCards, implicitTitle } from '@once-upon-a-diff/state/records/agents/implicit';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { runRegistry } from './registry.ts';

export const BACKFILL_DAYS = WEEK_DAYS;

export interface BackfillCounts {
  /** cards stored (or, in a dry run, that would be) */
  added: number;
  /** runs moved onto a card (`cardless`) */
  moved: number;
  /** runs with no run id: they cannot be moved, and are left */
  unmovable: number;
  /** ids already stored, or not a card id at all */
  skipped: number;
}

const startedAt = (run: LedgerAgent): number => run.started?.getTime() ?? 0;

const repoOf = (runs: LedgerAgent[]): string | null =>
  runs.find((run) => run.repo && REPO_RE.test(run.repo))?.repo ?? null;

const isWorkBranch = (branch: string | null | undefined): boolean =>
  !!branch && CARD_BRANCH_RE.test(branch) && !NON_WORK_BRANCHES.has(branch);

const branchOf = (runs: LedgerAgent[]): string | null =>
  [...runs].reverse().find((run) => isWorkBranch(run.branch))?.branch ?? null;

const sessionOf = (run: LedgerAgent): string | null =>
  run.session && SESSION_RE.test(run.session) ? run.session : null;

const startedFields = (run: LedgerAgent): { at?: string } =>
  run.started && run.started.getTime() <= Date.now() ? { at: run.started.toISOString() } : {};

/** The card's `add` as its first run tells it: title and note from the task, repo and branch only where the store would take them. */
function addFor(id: string, runs: LedgerAgent[]): AddInput {
  const first = runs[0];
  const task = runs.find((run) => run.task)?.task?.trim() ?? '';
  const title = implicitTitle(task) || first.name;
  return {
    id,
    title,
    note: task && task !== title ? task.slice(0, BACKLOG_NOTE_MAX) : null,
    repo: repoOf(runs),
    branch: branchOf(runs),
    session: sessionOf(first),
    source: 'agent',
    by: first.name.slice(0, RUN_NAME_MAX),
    ...startedFields(first),
  };
}

/** The id a cardless agent's card gets: `ic_bf` and 10 hex digits of its key, so the same agent always finds the same card. */
export const backfillCardId = (key: string): string =>
  `ic_bf${createHash('sha1').update(key).digest('hex').slice(0, 10)}`;

/** The runs with no card that `cardless` takes: not a standing helper, and open or ended (else started) within `days`. */
const inScope = (run: LedgerAgent, nowMs: number, days: number): boolean =>
  !run.card &&
  !run.standing &&
  (runIsOpen(run) || nowMs - (run.ended ?? run.started ?? new Date(0)).getTime() <= days * DAY_MS);

type StoreCard = (input: AddInput, count?: boolean) => void;

/** One `add`, unless the id is stored (a dry run reads and takes no lock). */
function cardStorer(
  store: BacklogStore,
  stored: Set<string>,
  counts: BackfillCounts,
  dryRun: boolean,
): StoreCard {
  return (input, count = true) => {
    const add = () => {
      if (stored.has(input.id as string) || store.items().some((one) => one.id === input.id)) {
        counts.skipped += count ? 1 : 0;
        return;
      }
      counts.added++;
      store.add(input);
    };
    if (dryRun) {
      if (stored.has(input.id as string)) {
        counts.skipped += count ? 1 : 0;
      } else {
        counts.added++;
        stored.add(input.id as string);
      }
      return;
    }
    withLock(store.file, add);
  };
}

const runsOf = (agent: LedgerAgent) => [...(agent.earlier ?? []), agent];

function cardlessGroups(agents: LedgerAgent[], nowMs: number, days: number) {
  const groups = new Map<string, LedgerAgent[]>();
  for (const run of agents.flatMap(runsOf)) {
    if (inScope(run, nowMs, days)) {
      groups.set(agentKey(run), [...(groups.get(agentKey(run)) ?? []), run]);
    }
  }
  return groups;
}

function moveCardless(
  groups: Map<string, LedgerAgent[]>,
  storeCard: StoreCard,
  counts: BackfillCounts,
  registry: ReturnType<typeof runRegistry> | null,
): void {
  for (const [key, found] of groups) {
    const movable = found
      .filter((run) => run.run)
      .sort((first, second) => startedAt(first) - startedAt(second));
    counts.unmovable += found.length - movable.length;
    if (!movable.length) {
      continue;
    }
    const id = backfillCardId(key);
    storeCard(addFor(id, movable), false);
    for (const run of movable) {
      counts.moved++;
      registry?.setCard(run, id, { by: 'backfill' });
    }
  }
}

function storeImplicitCards(
  agents: LedgerAgent[],
  stored: Set<string>,
  counts: BackfillCounts,
  storeCard: StoreCard,
): void {
  for (const card of implicitCards(agents)) {
    if (!BACKLOG_ID_RE.test(card.id) || stored.has(card.id)) {
      counts.skipped++;
      continue;
    }
    storeCard(addFor(card.id, card.runs));
  }
}

export function backfillCards(
  home: string,
  {
    dryRun = false,
    cardless = false,
    days = BACKFILL_DAYS,
    now = new Date(),
  }: { dryRun?: boolean; cardless?: boolean; days?: number; now?: Date } = {},
): BackfillCounts {
  const store = new BacklogStore(home);
  const counts: BackfillCounts = { added: 0, moved: 0, unmovable: 0, skipped: 0 };
  const stored = new Set(store.items().map((one) => one.id));
  const storeCard = cardStorer(store, stored, counts, dryRun);
  const { agents } = readAgents(home);

  storeImplicitCards(agents, stored, counts, storeCard);

  if (cardless) {
    const registry = dryRun ? null : runRegistry(home, 'none');
    moveCardless(cardlessGroups(agents, now.getTime(), days), storeCard, counts, registry);
  }
  return counts;
}

export const backfillLine = (counts: BackfillCounts, dryRun: boolean): string =>
  `${dryRun ? 'would add' : 'added'} ${counts.added} cards, ${dryRun ? 'move' : 'moved'} ${counts.moved} runs (${counts.unmovable} unmovable), skipped ${counts.skipped} stored`;

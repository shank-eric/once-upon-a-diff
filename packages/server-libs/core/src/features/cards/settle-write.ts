/*
 * `card settle --write` and `--undo`: the journal is on disk before the first card is touched; each card is read again just before its write
 * and skipped when it changed, or a run opened on it; a card closed that a run opens on during the batch gets its card back; undo puts back
 * the cards the journal says were dropped, while they are still dropped at that sweep's time.
 */
import {
  readSettleJournal,
  writeSettleJournal,
  type SettleJournalEntry,
  type SettleJournalRun,
} from '@once-upon-a-diff/adapters/stores/settle-journal';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { SettleRule } from '@once-upon-a-diff/state/queues/backlog/settle';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { closings, type Closing, type SettleDeps, type SettlePlan } from './settle-sweep.ts';
import { runsNaming } from './settle-facts.ts';

export interface SettleWritten {
  written: number;
  /** of those written, the cards marked done (a merged PR): `--undo` leaves them */
  markedDone: number;
  skipped: number;
  /** cards closed that a run opened on during the batch, put back */
  restored: string[];
}

export interface SettleUndone {
  undone: string[];
  /** written `done` entries (GitHub merged the PR: the same fact stands) and cards changed since, with why */
  left: string[];
}

const BATCH = 100;

const fingerprint = (item: BacklogItem | undefined) => JSON.stringify(item ?? null);

const cardOf = (store: BacklogStore, id: string) => store.items().find((one) => one.id === id);

/** Whether the card is dropped, and at this sweep's time (not by anything since). */
const isDroppedBySweep = (card: BacklogItem | undefined, sweptAt: string): card is BacklogItem =>
  !!card && isDropped(card) && card.dropped_at === sweptAt;

function refusal(plan: SettlePlan, rules: readonly SettleRule[]): string | null {
  if (!rules.length) {
    return '--write needs --rule: name the rules to write (C4, C5, C3, C1, C2)';
  }
  return rules.includes('C3') && plan.unreachable.length
    ? `C3 needs origin: could not ask ${plan.unreachable.map((one) => one.checkout).join(', ')}`
    : null;
}

/** Closes one planned card unless it changed or a run is open on it now; the journal entry says which. */
function closeOne(
  store: BacklogStore,
  { item, outcome }: Closing,
  entry: SettleJournalEntry,
  { sweptAt, openRuns }: { sweptAt: string; openRuns: Map<string, LedgerAgent[]> },
): boolean {
  if (
    fingerprint(cardOf(store, item.id)) !== fingerprint(item) ||
    openRuns.get(item.id)?.some(runIsOpen)
  ) {
    entry.status = 'skipped';
    entry.note = 'the card changed, or a run opened on it, since it was read';
    return false;
  }
  if (outcome.action === 'drop') {
    store.drop(item.id, `settle:${outcome.rule}`, sweptAt);
  } else {
    store.done(item.id, { mergedAt: outcome.factAt, by: `settle:${outcome.rule}` });
  }
  entry.status = 'written';
  return true;
}

/** Closes the cards `plan` chose under the rules named (none named: refused), a batch of 100 at a time. */
export function writeSettle(
  home: string,
  plan: SettlePlan,
  rules: readonly SettleRule[],
  deps: Pick<SettleDeps, 'agents' | 'now'>,
): SettleWritten {
  const refused = refusal(plan, rules);
  if (refused) {
    throw new Error(refused);
  }
  const chosen = closings(plan).filter((entry) => rules.includes(entry.outcome.rule));
  const result: SettleWritten = { written: 0, markedDone: 0, skipped: 0, restored: [] };
  if (!chosen.length) {
    return result;
  }
  const sweptAt = new Date(deps.now?.() ?? Date.now()).toISOString();
  const entries: SettleJournalEntry[] = chosen.map(({ item, outcome }) => ({
    id: item.id,
    rule: outcome.rule,
    action: outcome.action,
    fact_at: outcome.factAt,
    status: 'planned',
  }));
  const journal = [...readSettleJournal(home), { at: sweptAt, rules: [...rules], entries }];
  writeSettleJournal(home, journal);
  const store = new BacklogStore(home);
  for (let start = 0; start < chosen.length; start += BATCH) {
    const openRuns = runsNaming(deps.agents());
    chosen.slice(start, start + BATCH).forEach((closing, index) => {
      const closed = closeOne(store, closing, entries[start + index], { sweptAt, openRuns });
      result[closed ? 'written' : 'skipped'] += 1;
    });
    writeSettleJournal(home, journal);
  }
  result.restored = restoreOpened(store, entries, sweptAt, deps.agents());
  result.markedDone = entries.filter(
    (one) => one.status === 'written' && one.action === 'done',
  ).length;
  writeSettleJournal(home, journal);
  return result;
}

/** A card the sweep dropped that a run has opened on since goes back as it was: the run would otherwise sit on a closed card. */
function restoreOpened(
  store: BacklogStore,
  entries: SettleJournalEntry[],
  sweptAt: string,
  agents: LedgerAgent[],
): string[] {
  const opened = runsNaming(agents);
  const restored: string[] = [];
  for (const entry of entries.filter((one) => one.status === 'written' && one.action === 'drop')) {
    if (
      isDroppedBySweep(cardOf(store, entry.id), sweptAt) &&
      opened.get(entry.id)?.some(runIsOpen)
    ) {
      store.undrop(entry.id, 'settle:undo');
      entry.status = 'undone';
      entry.note = 'a run opened on it during the sweep';
      restored.push(entry.id);
    }
  }
  return restored;
}

/** Puts back every card the journal says a sweep dropped (those of `rules` when given), when it is still dropped at that sweep's time. */
export function undoSettle(home: string, rules?: readonly SettleRule[]): SettleUndone {
  const store = new BacklogStore(home);
  const journal = readSettleJournal(home);
  const result: SettleUndone = { undone: [], left: [] };
  for (const run of [...journal].reverse()) {
    const entries = run.entries.filter(
      (one) =>
        (one.status === 'written' || one.status === 'planned') &&
        (!rules || rules.includes(one.rule as SettleRule)),
    );
    for (const entry of entries) {
      undoEntry(store, run, entry, result);
    }
  }
  writeSettleJournal(home, journal);
  return result;
}

function undoEntry(
  store: BacklogStore,
  run: SettleJournalRun,
  entry: SettleJournalEntry,
  result: SettleUndone,
): void {
  const card = cardOf(store, entry.id);
  if (entry.action === 'done') {
    result.left.push(`${entry.id}  ${entry.rule}: landed by GitHub's merge, left done`);
  } else if (isDroppedBySweep(card, run.at)) {
    store.undrop(entry.id, 'settle:undo');
    entry.status = 'undone';
    result.undone.push(entry.id);
  } else if (!card && entry.status === 'written') {
    result.left.push(
      `${entry.id}  ${entry.rule}: archived, no longer in the backlog, left as it is`,
    );
  } else if (entry.status === 'written') {
    result.left.push(`${entry.id}  ${entry.rule}: changed since the sweep, left as it is`);
  }
}

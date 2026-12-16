/*
 * <home>/card-settle.journal.json: what `once-upon card settle --write` closed, written before the first card is touched and updated per batch, so
 * `--undo` can put each one back. One run per write, newest last; `at` is the sweep's time, which is also the `dropped_at` of every card it dropped.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from './fs/json-file.ts';

export interface SettleJournalEntry {
  id: string;
  rule: string;
  action: 'drop' | 'done';
  /** the recorded fact's own time (GitHub's merge time, the last run's end), kept here: the card is closed at the sweep's time */
  fact_at: string | null;
  status: 'planned' | 'written' | 'skipped' | 'undone';
  note?: string;
}

export interface SettleJournalRun {
  at: string;
  rules: string[];
  entries: SettleJournalEntry[];
}

const file = (home: string) => path.join(home, 'card-settle.journal.json');
const VERSION = 1;

export function readSettleJournal(home: string): SettleJournalRun[] {
  const stored = readJson<{ version?: number; runs?: unknown }>(file(home));
  return stored?.version === VERSION && Array.isArray(stored.runs)
    ? (stored.runs as SettleJournalRun[])
    : [];
}

/** Replaces the journal with these runs. A write that fails throws: no card is touched before its journal line is on disk. */
export function writeSettleJournal(home: string, runs: SettleJournalRun[]): void {
  writeJsonAtomic(file(home), { version: VERSION, runs });
}

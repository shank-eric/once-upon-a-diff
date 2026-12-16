import { appendArchive } from '@once-upon-a-diff/adapters/stores/fs/archive';
import { readLogText, replaceLog } from '@once-upon-a-diff/adapters/stores/fs/jsonl';
import { archiveRows, sizeLine } from './compact-lines.ts';

export interface CompactRun {
  home: string;
  now: Date;
  dryRun: boolean;
  report: string[];
}

export type CompactPlan = (whole: string) => { text: string; archived: string[] } | string | null;

export function compactOne(
  run: CompactRun,
  log: {
    file: string;
    name: string;
    store: string | null;
    plan: CompactPlan;
    swap?: { beforeSwap?: () => void };
  },
): void {
  const { home, now, dryRun, report } = run;
  const { file, name, store, plan, swap = {} } = log;
  const decide = (whole: string) => {
    const made = plan(whole);
    return typeof made === 'string' || made === null ? { text: made, archived: [] } : made;
  };
  if (dryRun) {
    const whole = readLogText(file);
    const made = decide(whole);
    if (made.text !== null) {
      report.push(
        `${sizeLine(name, { before: Buffer.byteLength(whole), after: Buffer.byteLength(made.text) }, made.archived.length)} (dry run, nothing written)`,
      );
    }
    return;
  }
  let archived = 0;
  const done = replaceLog(
    file,
    (whole) => {
      const made = decide(whole);
      if (made.text !== null && store && made.archived.length) {
        // the archive first: a crash from here on duplicates rows and loses none
        archived = appendArchive(home, store, archiveRows(made.archived, now));
      }
      return made.text;
    },
    { now, keepBackups: 1, ...swap },
  );
  if (done) {
    report.push(sizeLine(name, done, archived));
  }
}

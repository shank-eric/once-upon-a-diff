import { type Area } from '@once-upon-a-diff/terms/usage-actions';
import { type AreaOrNone } from '../areas.ts';

export interface FileUse {
  path: string;
  area: AreaOrNone;
  /** lines with code, from the file on disk */
  codeLines: number;
  /** lines no take ever ran, for the version on disk; null when the file was never loaded */
  uncovered: number | null;
  /** coverage was taken on an older version of the file than the one on disk */
  stale: boolean;
  mode: 'function' | 'lines' | null;
}

export interface AreaUse {
  area: Area | 'Unassigned';
  files: number;
  codeLines: number;
  uncoveredLines: number;
  neverLoaded: string[];
  routesTotal: number;
  routeCalls: number;
  routesZero: string[];
  commandsTotal: number;
  commandRuns: number;
  commandsZero: string[];
  actionsTotal: number;
  actionCounts: number;
  actionsZero: string[];
}

export interface Report {
  generatedAt: string;
  /** the window the counts cover */
  from: string;
  to: string;
  /** the window was narrowed by `since` (coverage stays "since start") */
  narrowed: boolean;
  partial: boolean;
  sources: {
    bridge: {
      since: string | null;
      lastFlush: string | null;
      starts: number;
      ageMs: number | null;
    };
    cli: { since: string | null; lastFlush: string | null };
    actions: { since: string | null; lastFlush: string | null };
  };
  cliRuns: number;
  areas: AreaUse[];
  files: FileUse[];
  routes: Record<string, number>;
  ui: Record<string, number>;
  commands: Record<string, number>;
  unmatched: number;
  unknownDropped: number;
  growth: { day: string; uncovered: number }[];
  since_last: SinceLast | null;
}

export interface SinceLast {
  at: string;
  newlyCoveredLines: Record<string, number>;
  firstHits: string[];
  movers: { name: string; delta: number }[];
  newRestarts: number;
}

export interface Snapshot {
  at: string;
  uncoveredByArea: Record<string, number>;
  counts: Record<string, number>;
  zero: string[];
  starts: number;
}

/** A name and how many times it was counted. */
export type Counts = Record<string, number>;

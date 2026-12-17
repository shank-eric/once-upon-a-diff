import type { RunResult, Runner } from '@once-upon-a-diff/adapters/os';
import type { WorktreeFacts } from '../worktree-facts.ts';

/** One git call in a folder (the scanner's runner, with the scan's own flags). */
export type GitCall = (cwd: string, args: string[], timeoutMs?: number) => Promise<RunResult>;

export interface MainInfo {
  path: string;
  repo: string | null;
  branch: string | null;
}

export interface Target {
  ref: string;
  sha: string;
}

/** The main checkout's detached HEAD is never a target: a commit only it holds could be lost. */
export interface Targets {
  defaultBranch: string | null;
  list: Target[];
}

export interface Scan {
  /** when the last scan finished (ms), null before the first */
  finished: number | null;
  scanning: boolean;
  items: WorktreeFacts[];
  prunable: { path: string; repo: string | null; line: string }[];
}

export interface ScannerOptions {
  home: string;
  /** config.json's checkout_dirs */
  dirs: () => string[];
  /** called when what read() returns changed */
  onChange?: () => void;
  run?: Runner;
  now?: () => number;
}

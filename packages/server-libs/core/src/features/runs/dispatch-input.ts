import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { RoundBase } from '@once-upon-a-diff/state/queues/backlog/round';

/** The roles `dispatch` takes: a run's own roles, and the fan-out chapter writer and finisher (runs of the storyteller role). */
export const DISPATCH_ROLES = [
  'author',
  'fixer',
  'critic',
  'storyteller',
  'helper',
  'research',
  'writer',
  'finisher',
] as const;
export type DispatchRole = (typeof DISPATCH_ROLES)[number];

export interface DispatchInput {
  card: string;
  role: DispatchRole;
  /** the folder dispatch runs in: any checkout or worktree of the repo */
  cwd: string;
  /** the launching (editor's) session, and its first 8 unless `sid` says */
  session?: string | null;
  sid?: string | null;
  name?: string | null;
  /** for a card with no branch: the branch it is stamped with */
  branch?: string | null;
  task?: string | null;
  check?: string | null;
  /** an author that only plans, or builds from a planner's notes file */
  plan?: boolean;
  fromNotes?: string | null;
  /** the base the critic's diff and the story run from; a critic or storyteller of a card's later round defaults to `origin/<branch>` (its sha), else the default branch */
  base?: string | null;
  findingsFrom?: string | null;
  /** a critic's findings file */
  out?: string | null;
  fanOut?: boolean;
  /** a fixer fixing a failed deploy: its code-changing amend keeps the card's approval */
  deployFix?: boolean;
  conflictFix?: boolean;
  rebase?: boolean;
  /** a critic's brief only: the commit the card's story was approved for, named when the latest fix was a conflict fix */
  approvedSha?: string;
  /** launch as general-purpose (the lean type is not installed, or the profile wants it): the brief carries the type's standing rules */
  general?: boolean;
  /** add the screenshot step to the brief even when the card names no UI work */
  look?: boolean;
  dir?: string | null;
  key?: string | null;
  story?: string | null;
  failed?: string | null;
  by?: string | null;
}

export interface Dispatched {
  name: string;
  role: DispatchRole;
  subagentType: string;
  model: string;
  effort: string;
  description: string;
  prompt: string;
  run: string;
  /** a critic or storyteller of the card's second round or later: the pushed tip it starts from, unless `base` was typed */
  round: RoundBase | null;
}

export type Item = ReturnType<BacklogStore['items']>[number];

export const text = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;

/** A text that is there, or undefined: what the brief takes for an optional part. */
export const optional = (value: unknown): string | undefined => text(value) ?? undefined;

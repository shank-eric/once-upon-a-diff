/**
 * Every time window that decides whether something is live, in one list for `once-upon doctor` to print: the story
 * listener's (terms/liveness.ts), the run's (terms/run-windows.ts) and GitHub's (github-windows.ts, named `github.<key>`).
 * test/windows.test.ts fails when an export of one of those is missing here.
 */
import * as liveness from '@once-upon-a-diff/terms/liveness';
import * as runs from '@once-upon-a-diff/terms/run-windows';
import { GITHUB_WINDOWS } from './github-windows.ts';

export interface WindowRow {
  name: string;
  millis: number;
}

const rowsOf = (module: Record<string, unknown>): WindowRow[] =>
  Object.entries(module).flatMap(([name, value]) =>
    typeof value === 'number' ? [{ name, millis: value }] : [],
  );

/** The story listener's windows, then the run's, then GitHub's: every number of the three modules. */
export const ALL_WINDOWS: readonly WindowRow[] = [
  ...rowsOf(liveness),
  ...rowsOf(runs),
  ...rowsOf(
    Object.fromEntries(
      Object.entries(GITHUB_WINDOWS).map(([key, millis]) => [`github.${key}`, millis]),
    ),
  ),
];

/** A window as short text: `30 min`, `24 h`, `15 s`. */
export function windowText(millis: number): string {
  if (millis % 3_600_000 === 0) {
    return `${millis / 3_600_000} h`;
  }
  if (millis % 60_000 === 0) {
    return `${millis / 60_000} min`;
  }
  return millis % 1000 === 0 ? `${millis / 1000} s` : `${millis} ms`;
}

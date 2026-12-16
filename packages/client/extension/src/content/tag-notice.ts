import type { Listening } from '@once-upon-a-diff/contracts/types';

/** A "no session listening" line for a repo. */
export interface MissingListener {
  repo: string;
  prompt: string;
  details: string;
  checkout: string | null;
}

/**
 * The page's "no session listening" lines: one per repo on the page whose listener is missing. listening is by repo.
 */
export function missingListeners(
  listening: Record<string, Partial<Listening> | null> | null | undefined,
): MissingListener[] {
  return Object.entries(listening || {})
    .filter(([, listener]) => listener && !listener.ok && listener.prompt)
    .map(([repo, listener]) => ({
      repo,
      prompt: listener!.prompt as string, // the filter keeps only listeners with a prompt
      details: listener!.details || '',
      checkout: listener!.checkout || null,
    }));
}

/**
 * The hover of one line of the notice: no session listening for this repo, and what Start listening does (the bridge types the
 * listen line into an idle Claude Code session in the repo). It gives the long form for a session without the skill, to type
 * by hand when no session can be typed into.
 */
export function noticeRowTitle(row: MissingListener): string {
  const how = row.checkout
    ? `Types ${row.prompt} into an idle Claude Code session in ${row.checkout}. With none, start Claude Code there and run it.`
    : `Types ${row.prompt} into an idle Claude Code session in your ${row.repo} checkout. With none, start Claude Code there and run it.`;
  return `${how}${row.details ? `\n\nWithout the once-upon-listen skill: ${row.details}` : ''}`;
}

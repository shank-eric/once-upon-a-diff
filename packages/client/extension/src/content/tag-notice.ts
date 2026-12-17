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

export function noticeRowTitle(row: MissingListener): string {
  const how = row.checkout
    ? `Types ${row.prompt} into an idle Claude Code session in ${row.checkout}. With none, start Claude Code there and run it.`
    : `Types ${row.prompt} into an idle Claude Code session in your ${row.repo} checkout. With none, start Claude Code there and run it.`;
  return `${how}${row.details ? `\n\nWithout the once-upon-listen skill: ${row.details}` : ''}`;
}

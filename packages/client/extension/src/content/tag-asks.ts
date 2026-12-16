import { plural } from '@once-upon-a-diff/terms/text';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import type { PrRef, StoryStatus } from '@once-upon-a-diff/contracts/types';

/** Does a Files changed URL's #ou-ask hash ask for the panel's Ask dock to open? */
export const wantsAskDock = (hash: string | null | undefined): boolean => hash === '#ou-ask';

/** The badge beside a PR's tag: what it says and where it links. */
export interface AnswersBadge {
  href: string;
  label: string;
  title: string;
}

/**
 * The badge beside a PR's tag when answers to its questions wait unread: "1 new answer", linking Files changed with the
 * Ask dock open. null when there are none. It is not a tag of its own: tagFor's one tag stays one.
 */
export function answersBadge(
  result: StoryStatus | null | undefined,
  { repo, number }: PrRef,
): AnswersBadge | null {
  const count = result && result.state === 'ready' ? result.unread_answers || 0 : 0;
  if (count < 1) {
    return null;
  }
  return {
    href: `${prUrl(repo, number, 'changes')}#ou-ask`,
    label: plural(count, 'new answer'),
    title: `${count === 1 ? 'An answer' : 'Answers'} to your question${count === 1 ? '' : 's'} in the story ${count === 1 ? 'is' : 'are'} unread. Opens the story with the Ask box open.`,
  };
}

/**
 * The panel state to open with: the Ask dock open when the URL asks for it (#ou-ask) and hasn't been honoured for this
 * URL yet, so closing the dock stays closed. `opened` is the URL it last opened the dock for.
 */
export function withAskDock<Ui extends object>(
  panel: Ui,
  { hash, href, opened }: { hash: string | null | undefined; href: string; opened?: string },
): { panel: Ui | (Ui & { chatOpen: true }); opened: string | undefined } {
  if (!wantsAskDock(hash) || opened === href) {
    return { panel, opened };
  }
  return { panel: { ...panel, chatOpen: true }, opened: href };
}

/** The step a Files changed URL's #ou-step-N hash asks the panel to open on, or null. */
export function stepOfHash(hash: string | null | undefined): number | null {
  const match = /^#ou-step-(\d{1,3})$/.exec(String(hash || ''));
  return match ? Number(match[1]) : null;
}

import path from 'node:path';
import { CARD_BRANCH_RE, SESSION_RE, STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { REPO_RE, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { recordedCard, type EnsureInput } from '@once-upon-a-diff/state/queues/backlog/ensure';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LearnedCard } from './learned.ts';

const TITLE_MAX = 200;
const WORKTREE_MAX = 500;

const cleanTitle = (title: string): string =>
  title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, TITLE_MAX)
    .trim();
const usableWorktree = (worktree: string | null | undefined): boolean =>
  !!worktree && path.isAbsolute(worktree) && worktree.length <= WORKTREE_MAX;
const validPr = (pr: number | null | undefined): boolean => !!pr && Number.isInteger(pr) && pr > 0;
const matches = (pattern: RegExp, value: string | null | undefined): boolean =>
  !!value && pattern.test(value);

/** The learned card with the facts the store would refuse dropped, or null when its repo or branch is one (the store throws on those). */
export function checkedCard(card: LearnedCard): LearnedCard | null {
  if (!REPO_RE.test(card.repo) || !CARD_BRANCH_RE.test(card.branch)) {
    return null;
  }
  return {
    ...card,
    title: cleanTitle(card.title) || card.branch,
    worktree: usableWorktree(card.worktree) ? card.worktree : null,
    pr: validPr(card.pr) ? card.pr : null,
    story: matches(STORY_ID_RE, card.story) ? card.story : null,
    session: matches(SESSION_RE, card.session) ? card.session : null,
  };
}

/** Whether a card in any state names this work's story on its repo (another PR's card is not the story's). */
export function hasCardFor(items: BacklogItem[], card: LearnedCard): boolean {
  return (
    !!card.story &&
    items.some(
      (item) =>
        item.story === card.story &&
        (card.repo ? sameRepo(item.repo, card.repo) : !item.repo) &&
        !(card.pr && item.pr && item.pr !== card.pr),
    )
  );
}

export const factsOf = (card: LearnedCard): Omit<EnsureInput, 'title'> => ({
  source: card.source,
  repo: card.repo,
  branch: card.branch,
  pr: card.pr,
  story: card.story,
  session: card.session,
  worktree: card.worktree,
});

export const retryKeyOf = (card: LearnedCard): string =>
  [card.repo, card.branch, card.pr, card.story, card.session].join('\0');

export const recordedOf = (items: BacklogItem[], card: LearnedCard): BacklogItem | undefined =>
  recordedCard(items, {
    repo: card.repo,
    number: card.pr ?? card.asked ?? null,
    recorded: card.recorded,
  });

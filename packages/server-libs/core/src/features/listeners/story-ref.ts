// `--story` takes a story id, a card id (its story: ADR-29), a PR (owner/name#N or URL) or a bare PR number in this repo.
import { repoOfCheckout, checkoutRoot } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { parsePrRef, storyIdForPr } from '@once-upon-a-diff/terms/ids';
import { BACKLOG_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';

/** The repo (owner/name) of the checkout that holds `cwd`, or null. */
export function repoAt(cwd: string): string | null {
  try {
    return repoOfCheckout(checkoutRoot(cwd));
  } catch {
    return null;
  }
}

function storyOfCard(home: string, text: string): string | null {
  const card = BACKLOG_ID_RE.test(text)
    ? new BacklogStore(home).items().find((one) => one.id === text)
    : undefined;
  if (!card) {
    return null;
  }
  if (!card.story) {
    throw new Error(`--story ${text}: that card has no story yet`);
  }
  return card.story;
}

/** `value` as a story id. `repoHere` says which repo a bare number means (the caller's checkout). */
export function resolveStory(home: string, value: string, repoHere: () => string | null): string {
  const text = String(value).trim();
  const cardStory = storyOfCard(home, text);
  if (cardStory) {
    return cardStory;
  }
  const pr = parsePrRef(text);
  let repo: string | null = pr ? pr.repo : null;
  const number = pr ? pr.number : /^\d+$/.test(text) && text;
  if (!number) {
    return text;
  }
  repo ||= repoHere();
  if (!repo) {
    throw new Error(`--story ${text}: run it in the repo's checkout, or say owner/name#${text}`);
  }
  const found = new StoryStore({ home }).find(repo, number);
  return found ? found.id : storyIdForPr(repo, number);
}

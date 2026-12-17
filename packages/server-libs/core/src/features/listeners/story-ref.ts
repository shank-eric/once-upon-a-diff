/*
 * The story a `--story` flag names. It takes the id itself, a card's id (the story the card holds: a question asked against the
 * card lands in the same inbox story and `state/` folder as one asked against the story, ADR-29), a PR (owner/name#N or its URL),
 * or a bare PR number in the repo of the checkout the command runs in. A PR's story is the one the bridge has for it, else the id `once-upon publish` will give it.
 */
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

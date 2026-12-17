import { branchWorkKey, storyWorkKey } from '@once-upon-a-diff/terms/ids';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import type { LocalEntry } from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { recordedCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { isClosed, isDropped, isSomeday } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { PrWatcher } from './pr-watcher.ts';
import type { Work } from './types.ts';
import { branchOfWork, recordedOf, type Start } from './work-basics.ts';

/** A work of its own for a local story that has no branch to share, shown while it waits for review (workCard drops it after). `card` is the story's recorded card, when it has one. */
function startStoryWork(
  works: Map<string, Work>,
  start: Start,
  local: InboxLocalStory,
  card?: BacklogItem,
): void {
  // a story of commits on a default branch, or of a commit range with no branch (one commit each, say): no
  // branch to share, so a card of its own
  const key = storyWorkKey(local.id);
  start({
    key,
    repo: local.repo,
    number: null,
    branch: null,
    story: null,
    mergedAt: null,
    title: local.title,
    built: true,
    card: card?.id,
  });
  (works.get(key) as Work).local = local;
}

/** The works on a local story's repo and branch. */
function worksOnBranch(
  works: Map<string, Work>,
  review: PrWatcher,
  local: InboxLocalStory,
): Work[] {
  return [...works.values()].filter(
    (work) =>
      work.repo &&
      local.repo &&
      sameRepo(work.repo, local.repo) &&
      branchOfWork(review, work) === local.branch,
  );
}

/** The stored card the work lands on by its record: a record on a dropped card, another repo's or one holding another PR is none. */
const landedOnRecord = (work: Work, stored: BacklogItem[]): BacklogItem | undefined =>
  recordedCard(stored, { repo: work.repo, number: work.number, recorded: recordedOf(work) });

/** The work's PR story (not merged) is the card's: it recorded no card the work lands on, or recorded this one. */
const prStoryStandsFor = (work: Work, card: BacklogItem, stored: BacklogItem[]): boolean =>
  !!work.story && !work.mergedAt && (landedOnRecord(work, stored) ?? card).id === card.id;

const isCardsOwnPr = (work: Work, card: BacklogItem): boolean =>
  !!card.pr && work.number === card.pr;

/** The card's story needs no work of its own when the work holds a story that is the card's or is the card's own PR. */
const alreadyShowsCard = (work: Work, card: BacklogItem, stored: BacklogItem[]): boolean =>
  prStoryStandsFor(work, card, stored) || isCardsOwnPr(work, card);

/**
 * A story its card holds goes on a work on its branch that has no story yet, else on a work of its own. A PR story on the branch, or the
 * card's own PR work, already holds the card's story; a branch reused by a landed and an open card has a work for each story.
 */
function placeBranchStory(
  works: Map<string, Work>,
  review: PrWatcher,
  start: Start,
  { local, card, stored }: { local: InboxLocalStory; card: BacklogItem; stored: BacklogItem[] },
): void {
  const repo = local.repo as string;
  const here = worksOnBranch(works, review, local);
  const free = here.find((work) => !work.story && !work.local && !work.mergedAt);
  if (free) {
    free.local = local;
    if (!free.number) {
      free.card = card.id;
    }
    return;
  }
  if (here.some((work) => alreadyShowsCard(work, card, stored))) {
    return;
  }
  const branchKeyed = branchWorkKey(repo, local.branch as string);
  const key = works.has(branchKeyed) ? storyWorkKey(local.id) : branchKeyed;
  start({
    key,
    repo,
    number: null,
    branch: local.branch,
    story: null,
    mergedAt: null,
    title: local.title,
    built: true,
    card: card.id,
  });
  (works.get(key) as Work).local = local;
}

/** A story its card holds: the card is not dropped or set aside for someday, and its story slot names this story. */
const isHeldByCard = (card: BacklogItem | undefined, local: InboxLocalStory): card is BacklogItem =>
  !!card && !isDropped(card) && !isSomeday(card) && card.story === local.id;

/** Whether a stored card of any state (dropped and landed included) names the story in its slot: it was judged with that card. */
const namedBySlot = (stored: BacklogItem[], local: InboxLocalStory): boolean =>
  stored.some((card) => card.story === local.id && sameRepo(card.repo, local.repo));

/** The stored card a story is held by: its recorded one, else (a story with none) the open card whose story slot names it. */
const cardOfStory = (stored: BacklogItem[], local: InboxLocalStory): BacklogItem | undefined =>
  stored.find((one) => one.id === local.card) ??
  (local.card
    ? undefined
    : stored.find(
        (one) => !isClosed(one) && one.story === local.id && sameRepo(one.repo, local.repo),
      ));

/** A story with no recorded card stands alone only while nobody has judged it (told in the last STORY_DAYS, which the story list enforces) and no stored card's slot names it. */
const standsAlone = ({ story, ever_approved }: LocalEntry, stored: BacklogItem[]): boolean =>
  !story.card &&
  !story.reviewed_at &&
  !story.approved_at &&
  !ever_approved &&
  !namedBySlot(stored, story);

/**
 * Local stories (a branch's story before any PR) go where the story's recorded card says (`meta.card`), never by a time or a
 * branch: on its card's work only when that card's story slot names it. A story with no recorded card is a work of its own.
 */
export function placeLocalStories(
  works: Map<string, Work>,
  review: PrWatcher,
  start: Start,
  { entries, stored }: { entries: LocalEntry[]; stored: BacklogItem[] },
): void {
  const held: { local: InboxLocalStory; card: BacklogItem }[] = [];
  for (const entry of entries) {
    const { story: local } = entry;
    const card = cardOfStory(stored, local);
    if (local.repo && standsAlone(entry, stored)) {
      startStoryWork(works, start, local);
    } else if (local.repo && isHeldByCard(card, local)) {
      held.push({ local, card });
    }
  }
  // an open card's story first: it takes a PR's work on the branch before a landed card's story does
  held.sort((one, other) => Number(isClosed(one.card)) - Number(isClosed(other.card)));
  for (const { local, card } of held) {
    if (isFeatureBranch(local.branch)) {
      placeBranchStory(works, review, start, { local, card, stored });
    } else {
      startStoryWork(works, start, local, card);
    }
  }
}

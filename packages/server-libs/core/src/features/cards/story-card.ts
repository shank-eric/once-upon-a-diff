/** The only place a story's card is chosen (ADR-26: joins are recorded, never inferred); a landed card is never it. */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isClosed, isLanded, standingOf } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { cardsOnBranch, ensureCard, findCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

/** The card of the open run `name` of this session (a run's sid is the front of the full session id), or null: none, or two cards. */
export function cardOfRun(home: string, name: string, session: string | null): string | null {
  if (!session) {
    return null;
  }
  const cards = new Set(
    readAgents(home)
      .agents.filter((run) => run.name === name && session.startsWith(run.sid) && runIsOpen(run))
      .map((run) => run.card)
      .filter(Boolean),
  );
  return cards.size === 1 ? [...cards][0]! : null;
}

const isLandedCard = (store: BacklogStore, id: string): boolean => {
  const card = store.items().find((one) => one.id === id);
  return !!card && standingOf(card) === 'landed';
};

/** A card named by flag or run is not checked here (the writer does), except that a landed one is passed over. */
export function cardForTold(
  home: string,
  story: {
    id: string;
    title: string;
    repo: string | null;
    branch: string | null;
    recorded?: string | null;
  },
  named: { card?: string | null; agent?: string | null; session?: string | null },
  warn: (line: string) => void = () => {},
): string | null {
  const given =
    named.card || (named.agent ? cardOfRun(home, named.agent, named.session ?? null) : null);
  const store = new BacklogStore(home);
  if (given && !isLandedCard(store, given)) {
    return given;
  }
  const recorded = store.items().find((one) => one.id === story.recorded);
  if (recorded && !isClosed(recorded)) {
    return recorded.id;
  }
  return story.repo ? cardOnBranch(store, { ...story, repo: story.repo }, warn) : null;
}

/** Several open cards: the one whose slot names this story, else one with an empty slot, else `findCard`'s first. */
function cardOnBranch(
  store: BacklogStore,
  story: { id: string; title: string; repo: string; branch: string | null },
  warn: (line: string) => void,
): string | null {
  const open = cardsOnBranch(store.items(), story.repo, story.branch);
  if (open.length > 1) {
    const taken =
      open.find((one) => one.story === story.id) ??
      open.find((one) => !one.story) ??
      findCard(open, { source: 'story', repo: story.repo, branch: story.branch })!;
    warn(
      `once-upon: ${open.map((one) => one.id).join(', ')} are all open on ${story.branch}: the story went to ${taken.id} (pass --card to pick another)`,
    );
    return taken.id;
  }
  if (open.length === 1) {
    return open[0].id;
  }
  if (!isFeatureBranch(story.branch)) {
    return null;
  }
  return ensureCard(store, {
    source: 'story',
    title: story.title,
    repo: story.repo,
    branch: story.branch,
    story: story.id,
    by: 'story',
  }).item.id;
}

const openOther = (items: BacklogItem[], named: string | null | undefined, card: string) =>
  items.find((one) => one.id === named && one.id !== card && !isClosed(one));

/** Only an empty slot is filled unless `takeSlot`; a closed card's slot is frozen; a story already on an open card keeps it. */
export function recordStoryCard(
  home: string,
  {
    story,
    card,
    takeSlot,
    warn = () => {},
  }: { story: string; card: string; takeSlot: boolean; warn?: (line: string) => void },
): string {
  const dir = new StoryStore({ home }).dirOf(story);
  if (!dir) {
    throw new Error(`no story ${story}`);
  }
  const store = new BacklogStore(home);
  const items = store.items();
  const item = items.find((one) => one.id === card);
  if (!item) {
    throw new Error(`no card ${card}`);
  }
  const file = path.join(dir, 'meta.json');
  const meta = readJson<StoryMeta>(file, null);
  if (!meta) {
    throw new Error(`no meta.json for ${story}`);
  }
  const before = openOther(items, meta.card, card);
  if (before) {
    warn(`once-upon: ${story} already names the open card ${before.id}; not moved to ${card}`);
    return before.id;
  }
  if (meta.card !== card) {
    writeJsonAtomic(file, { ...meta, card });
  }
  if (!isClosed(item) && (takeSlot || !item.story)) {
    store.link(card, { story, by: 'story' });
  }
  return card;
}

/** Fills an empty slot only (a PR story never replaces a local one) and makes no card: an unstored one is left out. */
export function recordPublishedCard(
  home: string,
  {
    story,
    card,
    warn = () => {},
  }: { story: string; card?: string | null; warn?: (line: string) => void },
): void {
  const dir = new StoryStore({ home }).dirOf(story);
  const kept = dir && readJson<StoryMeta>(path.join(dir, 'meta.json'), null)?.card;
  const stored = new Set(new BacklogStore(home).items().map((one) => one.id));
  const target = [card, kept].find((id): id is string => !!id && stored.has(id));
  if (target) {
    recordStoryCard(home, { story, card: target, takeSlot: false, warn });
  }
}

/** Why `id` cannot be a story's card (a flag with no value, no such card, an archived or landed one), or null when it is a stored card. */
export function whyNotCard(home: string, id: unknown): string | null {
  if (typeof id !== 'string' || !id) {
    return '--card needs a card id';
  }
  const card = new BacklogStore(home).items().find((one) => one.id === id);
  if (card) {
    return isLanded(card) ? `card ${id} has landed: name an open card` : null;
  }
  return archivedCards(home).some((one) => one.id === id)
    ? `card ${id} is archived: restore it first, or name another card`
    : `no card ${id}`;
}

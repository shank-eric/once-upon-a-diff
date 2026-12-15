/**
 * A local story names its card, written once when the story is told (ADR-26: joins are recorded, never inferred). The card is
 * chosen here and nowhere else: `--card`, else the card of the run that is telling it (found by session and name), else the open
 * card the story already names, else the one open card on its repo and branch, else (a feature branch only) a new card. `recordStoryCard` then writes `meta.card` and the
 * card's `story` slot together.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { isClosed } from '@once-upon-a-diff/state/queues/backlog/card-state';
import { cardsOnBranch, ensureCard } from '@once-upon-a-diff/state/queues/backlog/ensure';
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

/**
 * The card a story told now is for: the flag, the run's card, the open stored card its meta already names, the one open card on
 * its repo and branch, or a new card on a feature branch; null (with a warning for two open cards) when none. A story with no
 * repo gets only the first three. A card named by flag or run is not checked here: the writer does.
 */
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
  if (given) {
    return given;
  }
  const store = new BacklogStore(home);
  const recorded = store.items().find((one) => one.id === story.recorded);
  if (recorded && !isClosed(recorded)) {
    return recorded.id;
  }
  return story.repo ? cardOnBranch(store, { ...story, repo: story.repo }, warn) : null;
}

/** The one open card on the story's repo and branch, else a new one on a feature branch; null for two (warned) or a plain branch. */
function cardOnBranch(
  store: BacklogStore,
  story: { id: string; title: string; repo: string; branch: string | null },
  warn: (line: string) => void,
): string | null {
  const open = cardsOnBranch(store.items(), story.repo, story.branch);
  if (open.length > 1) {
    warn(
      `once-upon: ${open.map((one) => one.id).join(', ')} are all open on ${story.branch}: the story names no card (pass --card)`,
    );
    return null;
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

/**
 * Writes `card` into the story's meta.json and the story into the card's `story` slot (`takeSlot`: it replaces the slot's story;
 * otherwise it only fills an empty slot). A closed card's slot is the store's to keep frozen, so it takes only the meta side.
 * A story already naming a closed (or missing) card is rebound to the new one (a retell is new work); one naming an open
 * card keeps it, with a warning. Returns the card the story names after this.
 */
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

/** Why `id` cannot be a story's card (a flag with no value, no such card, an archived one), or null when it is a stored card. */
export function whyNotCard(home: string, id: unknown): string | null {
  if (typeof id !== 'string' || !id) {
    return '--card needs a card id';
  }
  if (new BacklogStore(home).items().some((one) => one.id === id)) {
    return null;
  }
  return archivedCards(home).some((one) => one.id === id)
    ? `card ${id} is archived: restore it first, or name another card`
    : `no card ${id}`;
}

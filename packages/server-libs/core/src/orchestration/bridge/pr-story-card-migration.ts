/*
 * PR stories published before they recorded their card (`doctor --fix`; plain `doctor` is the dry run and lists what it would do).
 * A story that is not merged gets `card` in its meta.json when exactly one card names it in its `story` slot, else when exactly one
 * card holds its repo and PR number (a lookup made here, where the fact is first written, never by the board). Every other one is
 * listed with why and left alone; a merged story is not looked at. A dropped card is never the story's, and a card that holds another PR is not named by it.
 * The writes are journaled in <home>/pr-story-card.migration.json before they are made; `doctor --undo-pr-story-cards` takes each
 * recorded `card` back out (only where it still says what the journal wrote and the story was not published again since: its
 * `published_at` is journaled). Each meta.json is re-read just before its write; a story that has a card by then is skipped.
 * A write keeps the meta.json's file time, which is part of the story's built time (`storyVersion`).
 */
import path from 'node:path';
import {
  readJson,
  writeJsonAtomic,
  writeJsonKeepingTime,
} from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import { isClosed, isDropped } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

export type PrLinkStep = 'named' | 'pr';

export const PR_STEP_WORDS: Record<PrLinkStep, string> = {
  named: 'its one card names it',
  pr: 'the one card that holds its PR',
};

export interface PrStoryCardResult {
  /** told with this card in its meta.json now (or, in a dry run, as it would be) */
  done: { id: string; card: string; step: PrLinkStep }[];
  /** left alone, with why */
  listed: { id: string; why: string }[];
}

interface Journal {
  written: { id: string; card: string; at: string; published: string | null }[];
}

export const prJournalFile = (home: string): string =>
  path.join(home, 'pr-story-card.migration.json');

const publishedOf = (meta: StoryMeta): string | null =>
  typeof meta.published_at === 'string' ? meta.published_at : null;

interface PrStory {
  id: string;
  file: string;
  meta: StoryMeta;
}

/** Each PR story that is not merged, its meta read raw (nothing filled in), with its folder. */
function openPrStories(home: string): PrStory[] {
  const stories = new StoryStore({ home });
  return stories.dirs().flatMap(({ id, dir }) => {
    const file = path.join(dir, 'meta.json');
    const meta = readJson<StoryMeta>(file, null);
    const merged = stories.readState(id, 'merged.json', null) !== null;
    return meta?.kind === 'github' && !merged ? [{ id, file, meta }] : [];
  });
}

const ids = (cards: BacklogItem[]): string => cards.map((one) => one.id).join(', ');

/** The card a PR story belongs to by the rule, or why none. */
function linkOf(
  story: PrStory,
  cards: BacklogItem[],
): { card: string; step: PrLinkStep } | { why: string } {
  const { repo, number } = story.meta;
  const holdsPr = (one: BacklogItem) => one.pr === number && sameRepo(one.repo, repo);
  const openHolder = cards.some((one) => !isClosed(one) && holdsPr(one));
  const named = cards.filter(
    (one) => one.story === story.id && (!one.pr || holdsPr(one)) && !(openHolder && isClosed(one)),
  );
  if (named.length === 1) {
    return { card: named[0].id, step: 'named' };
  }
  if (named.length > 1) {
    return { why: `${named.length} cards name it: ${ids(named)}` };
  }
  const holding = cards.filter(holdsPr);
  if (holding.length === 1) {
    return { card: holding[0].id, step: 'pr' };
  }
  return {
    why: holding.length
      ? `${holding.length} cards hold its PR: ${ids(holding)}`
      : 'no card names it or holds its PR (doctor does not make one)',
  };
}

/** Every link (with its step) and every story left alone (with why), one line each: what `doctor --pr-story-cards` prints. */
export const prStoryCardLines = ({ done, listed }: PrStoryCardResult): string[] => [
  ...done.map((one) => `link   ${one.id} -> ${one.card} (${one.step}: ${PR_STEP_WORDS[one.step]})`),
  ...listed.map((one) => `alone  ${one.id} (${one.why})`),
];

interface Options {
  write?: boolean;
  /** Test seam: called with a story's id between its re-read and its write. */
  between?: (id: string) => void;
}

/** Records the card on each open PR story the rule links (only with `write`, journaled first), and lists the rest. */
export function prStoriesToCard(
  home: string,
  { write = false, between = () => {} }: Options = {},
): PrStoryCardResult {
  const stored = new BacklogStore(home).items();
  const archived = archivedCards(home).filter((one) => !stored.some((card) => card.id === one.id));
  const cards = [...stored, ...archived].filter((one) => !isDropped(one));
  const result: PrStoryCardResult = { done: [], listed: [] };
  const planned: { id: string; file: string; card: string }[] = [];
  for (const story of openPrStories(home).filter((one) => !one.meta.card)) {
    const link = linkOf(story, cards);
    if ('card' in link) {
      planned.push({ id: story.id, file: story.file, card: link.card });
      result.done.push({ id: story.id, ...link });
    } else {
      result.listed.push({ id: story.id, why: link.why });
    }
  }
  if (write) {
    for (const one of planned) {
      if (!writeOne(home, one, between)) {
        result.done = result.done.filter((done) => done.id !== one.id);
        result.listed.push({
          id: one.id,
          why: 'it got a card while the migration ran: left as it is',
        });
      }
    }
  }
  return result;
}

function writeOne(
  home: string,
  { id, file, card }: { id: string; file: string; card: string },
  between: (id: string) => void,
): boolean {
  const meta = readJson<StoryMeta>(file, null);
  if (!meta || meta.card) {
    return false;
  }
  const journal = readJson<Journal>(prJournalFile(home), { written: [] }) ?? { written: [] };
  const row = { id, card, at: new Date().toISOString(), published: publishedOf(meta) };
  writeJsonAtomic(prJournalFile(home), {
    written: [...journal.written.filter((one) => one.id !== id), row],
  });
  between(id);
  const latest = readJson<StoryMeta>(file, null);
  if (!latest || latest.card) {
    writeJsonAtomic(prJournalFile(home), journal);
    return false;
  }
  writeJsonKeepingTime(file, { ...latest, card });
  return true;
}

/** Removes the card the journal wrote from one story's meta (re-read now); false when it changed since. */
function takeBack(file: string | undefined, row: Journal['written'][number]): boolean {
  const meta = file ? readJson<StoryMeta>(file, null) : null;
  if (!file || meta?.card !== row.card || publishedOf(meta) !== (row.published ?? null)) {
    return false;
  }
  const { card: _taken, ...rest } = meta;
  writeJsonKeepingTime(file, rest);
  return true;
}

/** Takes back what the journal says was written: a story's `card` goes only where it is still the one written and the story was not published again since. */
export function undoPrStoryCards(
  home: string,
  { between = () => {} }: Pick<Options, 'between'> = {},
): { undone: string[]; kept: string[] } {
  const journal = readJson<Journal>(prJournalFile(home), { written: [] }) ?? { written: [] };
  const files = new Map(
    new StoryStore({ home }).dirs().map(({ id, dir }) => [id, path.join(dir, 'meta.json')]),
  );
  const undone: string[] = [];
  const kept: string[] = [];
  for (const row of journal.written) {
    between(row.id);
    (takeBack(files.get(row.id), row) ? undone : kept).push(row.id);
  }
  if (journal.written.length) {
    writeJsonAtomic(prJournalFile(home), { written: [] });
  }
  return { undone, kept };
}

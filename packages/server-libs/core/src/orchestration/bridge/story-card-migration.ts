/*
 * Local stories told before they recorded their card (`doctor --fix`; plain `doctor` is the dry run and lists what it would do).
 * A story gets `card` in its meta.json only when exactly one card (stored, done or archived) names it in its `story` slot. Every
 * other story is listed with why and left alone: none names it, or several do (a branch reused after a landing). No branch is
 * matched, no time compared.
 * The writes are journaled in <home>/story-card.migration.json before they are made; `doctor --undo-story-cards` takes each
 * recorded `card` back out of its story (only where it still says what the journal wrote and was not told again since: its
 * `built_at` is journaled). Each meta.json is re-read just before its write; a story that has a card by then is skipped.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';

export interface StoryCardResult {
  /** told with this card in its meta.json now (or, in a dry run, as it would be) */
  done: { id: string; card: string }[];
  /** left alone, with why */
  listed: { id: string; why: string }[];
  /** a card's story names a local story that names another card, or a story names a card that is not there */
  disagree: string[];
}

interface Journal {
  written: { id: string; card: string; at: string; built: string | null }[];
}

export const journalFile = (home: string): string => path.join(home, 'story-card.migration.json');

function whyListed(
  id: string,
  named: BacklogItem[],
  cards: BacklogItem[],
  meta: StoryMeta,
): string {
  if (named.length > 1) {
    return `${named.length} cards name it: ${named.map((one) => one.id).join(', ')}`;
  }
  const { repo, branch } = meta;
  const onBranch = cards.filter(
    (one) => !!repo && !!branch && one.branch === branch && sameRepo(one.repo, repo),
  );
  return onBranch.length === 1
    ? `no card's story slot names it (${onBranch[0].id} is the one card on its branch: not taken without a say-so)`
    : "no card's story slot names it";
}

/** Each local story's meta, read raw (nothing filled in), with its folder. */
function localStories(home: string): { id: string; file: string; meta: StoryMeta }[] {
  return new StoryStore({ home }).dirs().flatMap(({ id, dir }) => {
    const file = path.join(dir, 'meta.json');
    const meta = readJson<StoryMeta>(file, null);
    return meta?.kind === 'local' ? [{ id, file, meta }] : [];
  });
}

/** Where a story and its card disagree: the card's slot names a story that names another card, or a story's card is unknown. */
function disagreements(
  stories: { id: string; meta: StoryMeta }[],
  stored: BacklogItem[],
  cards: BacklogItem[],
): string[] {
  const byId = new Map(stories.map((one) => [one.id, one.meta]));
  const lines: string[] = [];
  for (const item of stored) {
    const named = item.story ? byId.get(item.story) : null;
    if (named?.card && named.card !== item.id) {
      lines.push(`${item.id}'s story ${item.story} names ${named.card}`);
    }
  }
  for (const { id, meta } of stories) {
    if (meta.card && !cards.some((one) => one.id === meta.card)) {
      lines.push(`story ${id} names ${meta.card}, which is not a card`);
    }
  }
  return lines;
}

const builtOf = (meta: StoryMeta): string | null => meta.built_at ?? null;

/** Test seam: called with a story's id between its re-read and its write. */
interface Options {
  write?: boolean;
  between?: (id: string) => void;
}

/** Records the card on each local story that exactly one card names (only with `write`, journaled first), and lists the rest. */
export function storiesToCard(
  home: string,
  { write = false, between = () => {} }: Options = {},
): StoryCardResult {
  const stored = new BacklogStore(home).items();
  const cards = [...stored, ...archivedCards(home)];
  const stories = localStories(home);
  const result: StoryCardResult = {
    done: [],
    listed: [],
    disagree: disagreements(stories, stored, cards),
  };
  const planned: { id: string; file: string; card: string }[] = [];
  for (const { id, file, meta } of stories.filter((one) => !one.meta.card)) {
    const named = cards.filter((card) => card.story === id);
    if (named.length === 1) {
      planned.push({ id, file, card: named[0].id });
      result.done.push({ id, card: named[0].id });
    } else {
      result.listed.push({ id, why: whyListed(id, named, cards, meta) });
    }
  }
  if (write) {
    for (const { id, file, card } of planned) {
      if (!writeOne(home, { id, file, card }, between)) {
        result.done = result.done.filter((one) => one.id !== id);
        result.listed.push({ id, why: 'it got a card while the migration ran: left as it is' });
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
  const journal = readJson<Journal>(journalFile(home), { written: [] }) ?? { written: [] };
  const row = { id, card, at: new Date().toISOString(), built: builtOf(meta) };
  writeJsonAtomic(journalFile(home), {
    written: [...journal.written.filter((one) => one.id !== id), row],
  });
  between(id);
  const latest = readJson<StoryMeta>(file, null);
  if (!latest || latest.card) {
    writeJsonAtomic(journalFile(home), journal);
    return false;
  }
  writeJsonAtomic(file, { ...latest, card });
  return true;
}

/** Removes the card the journal wrote from one story's meta (re-read now); false when it changed since. */
function takeBack(file: string | undefined, row: Journal['written'][number]): boolean {
  const meta = file ? readJson<StoryMeta>(file, null) : null;
  if (!file || meta?.card !== row.card || builtOf(meta) !== (row.built ?? null)) {
    return false;
  }
  const { card: _taken, ...rest } = meta;
  writeJsonAtomic(file, rest);
  return true;
}

/** Takes back what the journal says was written: a story's `card` goes only where it is still the one written and the story was not told since. */
export function undoStoryCards(
  home: string,
  { between = () => {} }: Pick<Options, 'between'> = {},
): { undone: string[]; kept: string[] } {
  const journal = readJson<Journal>(journalFile(home), { written: [] }) ?? { written: [] };
  const files = new Map(localStories(home).map((one) => [one.id, one.file]));
  const rows = new Map(journal.written.map((row) => [row.id, row]));
  const undone: string[] = [];
  const kept: string[] = [];
  for (const row of rows.values()) {
    between(row.id);
    (takeBack(files.get(row.id), row) ? undone : kept).push(row.id);
  }
  if (journal.written.length) {
    writeJsonAtomic(journalFile(home), { written: [] });
  }
  return { undone, kept };
}

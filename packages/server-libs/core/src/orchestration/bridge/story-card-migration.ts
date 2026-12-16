/*
 * Local stories told before they recorded their card (`doctor --fix`; plain `doctor` is the dry run and lists what it would do).
 * A story gets `card` in its meta.json by the rule in story-card-rule.ts: the one card that names it, else the one card on its
 * branch, else (several name it) the card of the storyteller run whose outcome is its id, else the only one with recorded work.
 * Every other story is listed with why and left alone. A plain doctor counts them; `doctor --story-cards` is the dry run that prints
 * each link with the step that made it and each story left alone with why (storyCardLines), and writes nothing.
 * The writes are journaled in <home>/story-card.migration.json before they are made; `doctor --undo-story-cards` takes each
 * recorded `card` back out of its story (only where it still says what the journal wrote and was not told again since: its
 * `built_at` is journaled). Each meta.json is re-read just before its write; a story that has a card by then is skipped.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import {
  storyCardProblems,
  type StoryFact,
} from '@once-upon-a-diff/state/queues/backlog/invariants';
import { archivedAgentEvents } from '@once-upon-a-diff/state/records/agents/archive';
import { agentEventsIn } from '@once-upon-a-diff/state/records/agents/events-file';
import { agentsFile } from '@once-upon-a-diff/state/records/agents/read';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { ledgerFacts, linkOf, STEP_WORDS, type LinkStep } from './story-card-rule.ts';

export interface StoryCardResult {
  /** told with this card in its meta.json now (or, in a dry run, as it would be) */
  done: { id: string; card: string; step: LinkStep }[];
  /** left alone, with why */
  listed: { id: string; why: string }[];
}

interface Journal {
  written: { id: string; card: string; at: string; built: string | null }[];
}

export const journalFile = (home: string): string => path.join(home, 'story-card.migration.json');

/** Each local story's meta, read raw (nothing filled in), with its folder. */
function localStories(home: string): { id: string; file: string; meta: StoryMeta }[] {
  return new StoryStore({ home }).dirs().flatMap(({ id, dir }) => {
    const file = path.join(dir, 'meta.json');
    const meta = readJson<StoryMeta>(file, null);
    return meta?.kind === 'local' ? [{ id, file, meta }] : [];
  });
}

/** Where the told stories and the cards disagree (state's storyCardProblems), read from the home's cards. */
export const storyCardDisagreements = (home: string, stories: StoryFact[]): string[] =>
  storyCardProblems(stories, new BacklogStore(home).items(), archivedCards(home));

/** Every link (with its step) and every story left alone (with why), one line each: what `doctor --story-cards` prints. */
export const storyCardLines = ({ done, listed }: StoryCardResult): string[] => [
  ...done.map((one) => `link   ${one.id} -> ${one.card} (${one.step}: ${STEP_WORDS[one.step]})`),
  ...listed.map((one) => `alone  ${one.id} (${one.why})`),
];

const builtOf = (meta: StoryMeta): string | null => meta.built_at ?? null;

/** Test seam: called with a story's id between its re-read and its write. */
interface Options {
  write?: boolean;
  between?: (id: string) => void;
}

/** Records the card on each local story the rule links (only with `write`, journaled first), and lists the rest. */
export function storiesToCard(
  home: string,
  { write = false, between = () => {} }: Options = {},
): StoryCardResult {
  const stored = new BacklogStore(home).items();
  const cards = [...stored, ...archivedCards(home)];
  const stories = localStories(home);
  const result: StoryCardResult = { done: [], listed: [] };
  const facts = ledgerFacts(cards, [
    ...archivedAgentEvents(home),
    ...agentEventsIn(agentsFile(home)),
  ]);
  const planned: { id: string; file: string; card: string }[] = [];
  for (const { id, file, meta } of stories.filter((one) => !one.meta.card)) {
    const link = linkOf(
      id,
      meta,
      cards.filter((card) => card.story === id),
      facts,
    );
    if ('card' in link) {
      planned.push({ id, file, card: link.card });
      result.done.push({ id, ...link });
    } else {
      result.listed.push({ id, why: link.why });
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

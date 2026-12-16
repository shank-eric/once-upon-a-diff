import type { BoardCard, PrInfo } from '/assets/types.ts';
import { compactAge } from '/assets/terms/time.ts';
import { DAY_MS } from '/assets/terms/retention.ts';
import { plural } from '/assets/terms/text.ts';
import { FINDINGS_CHIPS, OUTSIDE_CHIP } from '/assets/board/shared.ts';
import type { AnswerBits } from '/assets/board/columns/story-answers.ts';

type ChipSpec = { text: string; mark: 'ok' | 'bad' | 'warn' | 'plain' };

const BUILDING_TEXT = {
  build: 'building the story',
  update: 'updating the story',
  rebuild: 'rebuilding the story',
  fix: 'fixing the code',
  write: 'writing the story',
} as const;

/** The PR's facts that need a look, as small labels: the one line on merging first, then missing approvals, changes requested, checks not passing, open threads (a PR that is all green shows none). */
export function prChips(pr: PrInfo): ChipSpec[] {
  if (pr.state === 'merged') {
    return [];
  }
  const said = (word: string) => !!pr.merge && pr.merge.text.includes(word);
  return [...mergeChips(pr, said), ...approvalChips(pr, said), ...checkChips(pr, said)];
}

function mergeChips(pr: PrInfo, said: (word: string) => boolean): ChipSpec[] {
  const chips: ChipSpec[] = [];
  if (pr.merge) {
    chips.push({ text: pr.merge.text, mark: pr.merge.tone });
  }
  if (pr.draft && !said('draft')) {
    chips.push({ text: 'Draft', mark: 'plain' });
  }
  return chips;
}

function approvalChips(pr: PrInfo, said: (word: string) => boolean): ChipSpec[] {
  const chips: ChipSpec[] = [];
  // only what needs attention: approvals still missing, never the all-green ones
  if (pr.required !== null && pr.approvals < pr.required) {
    chips.push({ text: `${pr.approvals}/${pr.required} approved`, mark: 'warn' });
  }
  if (pr.review === 'changes_requested' && !said('changes')) {
    chips.push({ text: 'Changes requested', mark: 'bad' });
  }
  return chips;
}

function checkChips(pr: PrInfo, said: (word: string) => boolean): ChipSpec[] {
  const chips: ChipSpec[] = [];
  const checks = {
    failure: ['Checks failing', 'bad'],
    pending: ['Checks running', 'warn'],
  } as const;
  if (pr.checks && pr.checks !== 'success' && !said('checks')) {
    chips.push({ text: checks[pr.checks][0], mark: checks[pr.checks][1] });
  }
  if (pr.unresolved > 0 && !said('threads')) {
    chips.push({ text: plural(pr.unresolved, 'open thread'), mark: 'warn' });
  }
  return chips;
}

/** The labels on a card: its PR's facts, then what is unconfirmed, approved, ahead, and what the story's answers say. */
export function cardChips(card: BoardCard, bits: AnswerBits): ChipSpec[] {
  const pr = card.pr;
  const chips = pr ? prChips(pr) : [];
  if (pr && card.pr_unconfirmed) {
    // GitHub has not answered lately (or yet): the PR's facts may be out of date
    chips.push({ text: 'unconfirmed', mark: 'plain' });
  }
  return [...chips, ...progressChips(card), ...flagChips(card, bits)];
}

function progressChips(card: BoardCard): ChipSpec[] {
  const chips: ChipSpec[] = [];
  if (card.ahead) {
    chips.push({
      text: card.ahead.diverged ? 'rewritten' : `${card.ahead.count} ahead`,
      mark: 'warn',
    });
  }
  if (card.column === 'waiting' && card.agents.some((agent) => agent.held_commit)) {
    chips.push({ text: 'built', mark: 'ok' });
  }
  return chips;
}

function flagChips(card: BoardCard, bits: AnswerBits): ChipSpec[] {
  const chips: ChipSpec[] = [];
  if (card.outside) {
    chips.push(OUTSIDE_CHIP);
  }
  if (card.findings) {
    chips.push(FINDINGS_CHIPS[card.findings]);
  }
  if (bits.chip) {
    chips.push({ text: bits.chip, mark: 'warn' });
  }
  return chips;
}

/** What a card's build is doing, and who for, and for how long. */
function buildingNote(building: NonNullable<BoardCard['building']>, now: number): string {
  const age = compactAge(building.since, now);
  return `${BUILDING_TEXT[building.kind]}${building.by ? ` (${building.by})` : ''}${age && ` · ${age}`}`;
}

/** The lines on a card for what is going on that the column alone doesn't say. */
export function cardNotes(card: BoardCard, now: number): string[] {
  const notes: string[] = [];
  if (card.building) {
    notes.push(buildingNote(card.building, now));
  }
  return [...notes, ...holdNotes(card), ...workDetailNotes(card), ...storyNotes(card)];
}

function holdNotes(card: BoardCard): string[] {
  // the On hold column says it is held: the note is only the reason
  return card.on_hold?.reason ? [card.on_hold.reason] : [];
}

function workDetailNotes(card: BoardCard): string[] {
  if (card.kind !== 'work' || !card.detail) {
    return [];
  }
  // a work card On hold for its base: its detail names the card it waits for ("waits for <title>"); a backlog card shows the chip
  const waits = card.column === 'hold' && !card.on_hold;
  // a work card released for review but not shippable: its detail says "ships after <title>" (backlog cards carry it as a chip)
  const ships = card.column !== 'hold' && card.detail.startsWith('ships after ');
  return waits || ships ? [card.detail] : [];
}

function storyNotes(card: BoardCard): string[] {
  const notes: string[] = [];
  const pr = card.pr;
  // one item whose title is the card's own says nothing more
  const fromBacklog = (card.from_backlog ?? []).filter((item) => item.title !== card.title);
  if (fromBacklog.length) {
    notes.push(`from backlog: ${fromBacklog.map((item) => item.title).join(', ')}`);
  }
  if (card.story?.unread) {
    notes.push('the story has a new version since you last opened it');
  }
  if (pr && !pr.mine && pr.author) {
    notes.push(`${pr.author}'s PR${pr.review_requested ? ', your review is requested' : ''}`);
  }
  return notes;
}

const PARKED_AGE_MS = DAY_MS;
const PARKED_WARN_MS = 3 * DAY_MS;

/** The clock a card ages from: the hold's own time for an On hold card, else its since. */
export function parkedSince(card: BoardCard): string | null | undefined {
  return card.column === 'hold' ? (card.on_hold?.at ?? card.since) : card.since;
}

/** The one age of a card parked in Agent checks or On hold, once it has waited a day: its clock (the hold's own time for a hold) and its tone. */
export function parkedAge(card: BoardCard, now: number): { text: string; warn: boolean } | null {
  const parked = card.column === 'checks' || card.column === 'hold';
  const since = parkedSince(card);
  const started = Date.parse(since ?? '');
  if (!parked || Number.isNaN(started) || now - started < PARKED_AGE_MS) {
    return null;
  }
  return { text: compactAge(since, now, 24), warn: now - started >= PARKED_WARN_MS };
}

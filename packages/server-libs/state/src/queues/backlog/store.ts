/** BacklogStore: the items in <home>/backlog.jsonl, and the checks on what an add, a link or an edit writes. */
import {
  BACKLOG_ID_RE,
  CARD_BRANCH_RE,
  RUN_NAME_MAX,
  SESSION_RE,
  STORY_ID_RE,
} from '@once-upon-a-diff/terms/patterns';
import { CARD_SOURCES, readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { strictBacklogEvent } from '@once-upon-a-diff/contracts/files/strict';
import { checkWrite } from '@once-upon-a-diff/foundation/shared-files';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { BACKLOG_NOTE_MAX, SHA_RE } from '@once-upon-a-diff/terms/text';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { appendBacklogEvent } from '@once-upon-a-diff/adapters/stores/backlog-file';
import { moveFileInto } from '@once-upon-a-diff/adapters/stores/fs/files';
import { slug } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { isWorktreesFolder } from './worktree-check.ts';
import { runIsOpen } from '../../records/agents/events.ts';
import { AgentRegistry } from '../../records/agents/registry/index.ts';
import {
  displayStateOf,
  isClosed,
  isDropped,
  isLanded,
  isListed,
  isOpenState,
} from './card-state.ts';
import { workAgent } from './phase.ts';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { clean, count, optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import type { CardLookup } from '../../records/agents/registry/index.ts';
import type { BacklogItem, CardSource } from './types.ts';
import { backlogEventsIn, foldBacklogEvents, pastIso, waitChainReaches } from './fold.ts';
import type {
  AddInput,
  BacklogStorage,
  DoneInput,
  EditInput,
  LinkInput,
  MoveTo,
} from './inputs.ts';

const TITLE_MAX = 200;
const NOTE_MAX = BACKLOG_NOTE_MAX; // long enough for a plan or a repro: the CLI takes one from a file or stdin
const BY_MAX = RUN_NAME_MAX;

const cardSource = (value: string): CardSource => {
  if (!(CARD_SOURCES as readonly string[]).includes(value)) {
    throw new Error(`the source must be one of ${CARD_SOURCES.join(', ')}`);
  }
  return value as CardSource;
};

/** An ISO time that is not in the future, as written. */
function pastTime(value: string): string {
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) || !Number.isFinite(time)) {
    throw new Error('the time must be an ISO date (2026-11-18T12:00:00.000Z)');
  }
  if (time > Date.now()) {
    throw new Error('the time cannot be in the future');
  }
  return new Date(time).toISOString();
}

/** The checked worktree, PR, story and session of an add or a link: only the ones given (a null or empty one is left out). */
function cardFacts(input: {
  worktree?: string | null;
  pr?: number | null;
  story?: string | null;
  session?: string | null;
}): { worktree?: string; pr?: number; story?: string; session?: string } {
  const worktree = clean(input.worktree, 'the worktree', 500);
  if (worktree && !path.isAbsolute(worktree)) {
    throw new Error('the worktree must be an absolute path');
  }
  const pr = count(input.pr, 'the PR number');
  const story = optional(input.story, 'the story', STORY_ID_RE);
  const session = optional(input.session, 'the session', SESSION_RE);
  return {
    ...(worktree ? { worktree } : {}),
    ...(pr ? { pr } : {}),
    ...(story ? { story } : {}),
    ...(session ? { session } : {}),
  };
}

/** What an edit changes: only the fields that differ from the card now, checked. */
function editChanges(item: BacklogItem, input: EditInput): Record<string, string> {
  const changes: Record<string, string> = {};
  if (input.title !== undefined) {
    const title = clean(input.title, 'the title', TITLE_MAX);
    if (!title) {
      throw new Error('a title is needed');
    }
    if (title !== item.title) {
      changes.title = title;
    }
  }
  if (input.note !== undefined) {
    const note = clean(input.note, 'the note', NOTE_MAX, true);
    if (note !== (item.note ?? '')) {
      changes.note = note;
    }
  }
  if (input.repo !== undefined) {
    const repo = optional(input.repo, 'the repo', REPO_RE) ?? '';
    if (repo !== (item.repo ?? '')) {
      changes.repo = repo;
    }
  }
  if (input.story !== undefined) {
    const story = optional(input.story, 'the story', STORY_ID_RE) ?? '';
    if (story !== (item.story ?? '')) {
      changes.story = story;
    }
  }
  return changes;
}

/** The items in <home>/backlog.jsonl. */
export class BacklogStore implements BacklogStorage {
  declare file: string;

  private readonly home: string;

  constructor(home: string) {
    this.home = home;
    this.file = path.join(home, 'backlog.jsonl');
  }

  items(): BacklogItem[] {
    return foldBacklogEvents(backlogEventsIn(this.file));
  }

  /** The listed items (isListed): what the board and the lists show. `items()` is every stored card, for finding one by its id. */
  listed(): BacklogItem[] {
    return this.items().filter(isListed);
  }

  private append(event: Record<string, unknown>, stamp: string = new Date().toISOString()): void {
    // the line is stamped with its time as it is appended (`at` is a backfilled card's own); the check sees the same
    checkWrite(this.file, { ...event, at: stamp }, readBacklogEvent, strictBacklogEvent);
    appendBacklogEvent(this.file, event, stamp);
  }

  private find(id: string): BacklogItem {
    const item = this.items().find((one) => one.id === id);
    if (!item) {
      throw new Error(`no backlog item ${id}`);
    }
    return item;
  }

  add(input: AddInput): BacklogItem {
    const title = clean(input.title, 'the title', TITLE_MAX);
    if (!title) {
      throw new Error('a title is needed');
    }
    const id = optional(input.id, 'the id', BACKLOG_ID_RE) ?? newId('bl');
    if (input.id && this.items().some((one) => one.id === id)) {
      throw new Error(`${id} is already a card`);
    }
    this.append(
      {
        op: 'add',
        id,
        title,
        note: clean(input.note, 'the note', NOTE_MAX, true) || null,
        repo: optional(input.repo, 'the repo', REPO_RE),
        branch: optional(input.branch, 'the branch', CARD_BRANCH_RE),
        by: clean(input.by, 'the name', BY_MAX) || 'cli',
        ...cardFacts(input),
        ...(input.source && input.source !== 'backlog' ? { source: cardSource(input.source) } : {}),
      },
      input.at ? pastTime(input.at) : undefined,
    );
    return this.find(id);
  }

  /**
   * Writes facts learned about a card onto it (ADR-29), only the ones that differ from what it has (nothing is appended when
   * none does). A card that is dropped or landed takes none: the item comes back as it was.
   */
  link(id: string, input: LinkInput): BacklogItem {
    const item = this.find(id);
    if (isClosed(item)) {
      return item;
    }
    const facts = cardFacts(input);
    const repo = optional(input.repo, 'the repo', REPO_RE);
    const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
    const given = {
      repo,
      branch,
      worktree: facts.worktree,
      pr: facts.pr,
      story: facts.story,
      session: facts.session,
    };
    // only what is given and differs from what the card has
    const changes: Record<string, unknown> = Object.fromEntries(
      Object.entries(given).filter(
        ([key, value]) => value && value !== item[key as keyof typeof given],
      ),
    );
    if (input.source === 'backlog' && !isListed(item)) {
      changes.source = 'backlog';
    }
    if (input.mergeNoticedAt && !item.merge_noticed_at) {
      changes.merge_noticed_at = input.mergeNoticedAt;
    }
    if (Object.keys(changes).length) {
      this.append({ op: 'link', id, ...changes, by: clean(input.by, 'the name', BY_MAX) || 'cli' });
    }
    return this.find(id);
  }

  /**
   * Lists a stored card an agent made (`backlog adopt`): its source becomes `backlog`, with the title and note typed when given.
   * One step under the file's lock.
   */
  adopt(
    id: string,
    input: { title?: string | null; note?: string | null; by?: string | null } = {},
  ): BacklogItem {
    return withLock(this.file, () => {
      const item = this.find(id);
      if (isListed(item)) {
        throw new Error(`${id} is already a card`);
      }
      this.link(id, { source: 'backlog', by: input.by });
      const changes = {
        ...(input.title ? { title: input.title } : {}),
        ...(input.note ? { note: input.note } : {}),
      };
      return Object.keys(changes).length ? this.edit(id, changes, input.by) : this.find(id);
    });
  }

  start(
    id: string,
    input: { branch: string; repo?: string | null; by?: string | null },
  ): BacklogItem {
    const item = this.find(id);
    if (isDropped(item)) {
      throw new Error(`${id} was dropped`);
    }
    const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
    if (!branch) {
      throw new Error('a branch is needed');
    }
    this.append({
      op: 'start',
      id,
      branch,
      repo: optional(input.repo, 'the repo', REPO_RE),
      by: clean(input.by, 'the name', BY_MAX) || 'cli',
    });
    return this.find(id);
  }

  /**
   * Records the card's link to its work (ADR-25): the repo and branch its runs work on. One append under the lock, none when the card
   * already has exactly this one. A dropped card takes none.
   */
  attach(id: string, input: { repo: string; branch: string; by?: string | null }): BacklogItem {
    return withLock(this.file, () => {
      const item = this.find(id);
      if (isDropped(item)) {
        return item;
      }
      const repo = optional(input.repo, 'the repo', REPO_RE);
      const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
      if (!repo || !branch) {
        throw new Error('a repo and a branch are needed to attach');
      }
      if (item.attached?.repo === repo && item.attached.branch === branch) {
        return item;
      }
      this.append({
        op: 'attach',
        id,
        repo,
        branch,
        by: clean(input.by, 'the name', BY_MAX) || 'cli',
      });
      return this.find(id);
    });
  }

  /** Puts the card on hold, with the reason when given (or releases it): paused, its work still counts. A closed card has none to hold. */
  hold(id: string, held: boolean, who?: string | null, reason?: string | null): BacklogItem {
    const item = this.find(id);
    if (isClosed(item)) {
      throw new Error(
        `${id} is ${displayStateOf(item)}, only a card still open or started can be on hold`,
      );
    }
    const why = held ? clean(reason, 'the reason', NOTE_MAX, true) : '';
    this.append({
      op: 'hold',
      id,
      on: held,
      ...(why ? { reason: why } : {}),
      by: clean(who, 'the name', BY_MAX) || 'cli',
    });
    return this.find(id);
  }

  /** Records that the card's critic is skipped (or clears that): a built card with no passing critic is then Ready, not Agent checks. */
  skipCritic(id: string, skipped: boolean, who?: string | null): BacklogItem {
    const item = this.find(id);
    if (isDropped(item)) {
      throw new Error(`${id} was dropped`);
    }
    this.append({
      op: 'skip_critic',
      id,
      on: skipped,
      by: clean(who, 'the name', BY_MAX) || 'cli',
    });
    return this.find(id);
  }

  /** Marks the card as waiting for another card (or clears the mark with null). Refused for itself, an unknown card and a cycle. */
  after(id: string, other: string | null, who?: string | null): BacklogItem {
    const item = this.find(id);
    if (isDropped(item)) {
      throw new Error(`${id} was dropped`);
    }
    if (other) {
      const target = this.find(other);
      if (target.id === item.id) {
        throw new Error(`${id} cannot wait for itself`);
      }
      if (waitChainReaches(target, item.id, this.items())) {
        throw new Error(
          `${target.id} already waits for ${item.id}, so ${id} would wait in a cycle`,
        );
      }
    }
    this.append({
      op: 'after',
      id,
      ...(other ? { other: this.find(other).id } : {}),
      by: clean(who, 'the name', BY_MAX) || 'cli',
    });
    return this.find(id);
  }

  /**
   * Puts an open card in the Someday section (or back in the main list, in its old place). Refused for a started, done or
   * dropped card, and for one whose run is open (the card's runs say it is worked): `agents` is the registry's.
   */
  someday(
    id: string,
    aside: boolean,
    who?: string | null,
    agents: LedgerAgent[] = [],
  ): BacklogItem {
    const item = this.find(id);
    if (aside && (!isOpenState(item) || isLanded(item))) {
      throw new Error(`${id} is ${displayStateOf(item)}, only an open card can be someday`);
    }
    // a finished run's card is free; dispatch registers its run in the same call, so a card just handed out has one
    const run = workAgent(item, agents);
    if (aside && run && runIsOpen(run)) {
      throw new Error(`${id} is worked by ${run.name}: it can be someday once that run is over`);
    }
    this.append({ op: 'someday', id, on: aside, by: clean(who, 'the name', BY_MAX) || 'cli' });
    return this.find(id);
  }

  move(id: string, where: MoveTo, who?: string | null): BacklogItem {
    this.find(id);
    const name = clean(who, 'the name', BY_MAX) || 'cli';
    if ('before' in where) {
      if (where.before === id || !this.items().some((one) => one.id === where.before)) {
        throw new Error(`no backlog item ${where.before} to put it before`);
      }
      this.append({ op: 'move', id, before: where.before, by: name });
    } else if (where.edge === 'top' || where.edge === 'bottom') {
      this.append({ op: 'move', id, edge: where.edge, by: name });
    } else {
      throw new Error('move it before another item, or to the top or bottom');
    }
    return this.find(id);
  }

  /** Marks the card as research (no code), or clears that: its research run's done hand-back then lands it. */
  research(id: string, marked: boolean, who?: string | null): BacklogItem {
    const item = this.find(id);
    if (isDropped(item)) {
      throw new Error(`${id} was dropped`);
    }
    this.append({ op: 'research', id, on: marked, by: clean(who, 'the name', BY_MAX) || 'cli' });
    return this.find(id);
  }

  /**
   * Changes an open card's title, note or repo, appending only what differs from now (nothing appended when nothing does).
   * A started, done or dropped item is refused, except that a started card that has not landed takes its story (a repair).
   */
  edit(id: string, input: EditInput, who?: string | null): BacklogItem {
    const item = this.find(id);
    const storyOnly =
      input.title === undefined && input.note === undefined && input.repo === undefined;
    const editable = item.state === 'open' || (item.state === 'started' && storyOnly);
    if (!editable || isLanded(item)) {
      throw new Error(`${id} is ${displayStateOf(item)}, only an open card can be edited`);
    }
    const changes = editChanges(item, input);
    if (Object.keys(changes).length) {
      this.append({ op: 'edit', id, ...changes, by: clean(who, 'the name', BY_MAX) || 'cli' });
    }
    return this.find(id);
  }

  /** Records that a started item's work landed (deploy-local.sh, or the board seeing its PR merge), with the sha it landed as when known. */
  done(id: string, input: DoneInput = {}): BacklogItem {
    const item = this.find(id);
    if (isDropped(item)) {
      throw new Error(`${id} is dropped, only a started or open item can be done`);
    }
    const mergedAt = pastIso(input.mergedAt);
    this.append({
      op: 'done',
      id,
      sha: optional(input.sha, 'the sha', SHA_RE),
      ...(mergedAt ? { merged_at: mergedAt } : {}),
      ...(input.outcome?.trim() ? { outcome: clean(input.outcome, 'the outcome') } : {}),
      by: clean(input.by, 'the name', BY_MAX) || 'cli',
    });
    const landed = this.find(id);
    this.finishParkedRuns(id, landed.landed_sha ?? null);
    this.archiveNotes(landed);
    return landed;
  }

  /**
   * A landed card's `<branch>.notes.md` and the plan check's `check-<branch>.notes.md` move into `<worktrees>/notes-archive/` (the
   * worktrees folder is the one its worktree link sits in; a link to a main checkout archives nothing), under a dated or numbered name when that name is taken. A file an open
   * card names, or one an open run still uses, stays. No link, no notes file or a move that fails leaves the landing as it is.
   */
  private archiveNotes(item: BacklogItem): void {
    if (!item.worktree || !item.branch) {
      return;
    }
    const trees = path.dirname(item.worktree);
    if (!isWorktreesFolder(trees)) {
      return;
    }
    const name = slug(item.branch);
    const inUse = this.notesInUse(item.id);
    for (const file of [`${name}.notes.md`, `check-${name}.notes.md`]) {
      if (inUse(file, item.branch)) {
        continue;
      }
      try {
        moveFileInto(path.join(trees, file), path.join(trees, 'notes-archive'));
      } catch (error) {
        console.warn(`landing ${item.id}: could not archive ${file}: ${String(error)}`);
      }
    }
  }

  /** Whether a notes file is still needed: another card not done or dropped names it, or an open run has that notes file or branch. */
  private notesInUse(landedId: string): (file: string, branch: string) => boolean {
    const openText = this.items()
      .filter((card) => card.id !== landedId && !isClosed(card))
      .map((card) => `${card.title}\n${card.note ?? ''}`)
      .join('\n');
    const { board } = readSettings(this.home);
    const openRuns = new AgentRegistry(this.home, {
      ledger: board.ledgerFile,
      progress: board.progressFile,
    })
      .agents()
      .filter(runIsOpen);
    return (file, branch) =>
      openText.includes(file) ||
      openRuns.some((run) => run.branch === branch || path.basename(run.notes ?? '') === file);
  }

  /**
   * A landed card's runs still parked in review (a storyteller's, say) are over: finished "landed at <sha>" with the ledger line
   * `agent finish` writes, so the card is never in Ready to review. One run that will not finish is logged and skipped: the card is landed.
   */
  private finishParkedRuns(id: string, sha: string | null): void {
    const { board } = readSettings(this.home);
    const registry = new AgentRegistry(this.home, {
      ledger: board.ledgerFile,
      progress: board.progressFile,
    });
    for (const run of registry.agents()) {
      if (run.card !== id || !run.review || !runIsOpen(run)) {
        continue;
      }
      try {
        registry.finish(run.name, {
          sid: run.sid,
          run: run.run,
          noCommit: true,
          by: 'land',
          outcome: sha ? `landed at ${sha}` : 'landed',
        });
      } catch (error) {
        console.warn(`landing ${id}: could not finish ${run.name}: ${String(error)}`);
      }
    }
  }

  /** `closedAt`: when GitHub closed the card's PR unmerged (`dropped_at` is that time); a time that does not parse, or is in the future, is ignored like a merge time. */
  drop(id: string, who?: string | null, closedAt?: string | null): BacklogItem {
    this.find(id);
    const closed = pastIso(closedAt);
    this.append({
      op: 'drop',
      id,
      ...(closed ? { closed_at: closed } : {}),
      by: clean(who, 'the name', BY_MAX) || 'cli',
    });
    return this.find(id);
  }

  /** Puts a dropped item back as it was before its latest drop (state, attach, start, hold, someday, the old `dropped_at`); an item that is not dropped is returned as it is. */
  undrop(id: string, who?: string | null): BacklogItem {
    if (!isDropped(this.find(id))) {
      return this.find(id);
    }
    this.append({ op: 'undrop', id, by: clean(who, 'the name', BY_MAX) || 'cli' });
    return this.find(id);
  }

  /** Brings a dropped item back as an open one, with the same id (so an id a registry event or a log line names still means it). */
  reopen(id: string, who?: string | null): BacklogItem {
    const item = this.find(id);
    if (!isDropped(item)) {
      throw new Error(`${id} is ${item.state}, only a dropped item can be reopened`);
    }
    this.append({ op: 'reopen', id, by: clean(who, 'the name', BY_MAX) || 'cli' });
    return this.find(id);
  }
}

/** The registry's view of the cards (registry.ts's CardLookup): a run that names a card is checked against it. */
export const cardLookup =
  (store: Pick<BacklogStore, 'items'>): CardLookup =>
  (id) => {
    const item = store.items().find((one) => one.id === id);
    let closed: 'dropped' | 'landed' | null = null;
    if (item && isDropped(item)) {
      closed = 'dropped';
    } else if (item && isLanded(item)) {
      closed = 'landed';
    }
    return item
      ? {
          id,
          closed,
          repo: item.repo,
          branch: item.branch,
          worktree: item.worktree,
          agentMade: item.source === 'agent',
        }
      : null;
  };

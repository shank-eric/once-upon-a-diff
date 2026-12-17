/** BacklogStore: the items in <home>/backlog.jsonl, and the checks on what an add, a link or an edit writes. */
import path from 'node:path';
import { readBacklogEvent } from '@once-upon-a-diff/contracts/files/schemas';
import { strictBacklogEvent } from '@once-upon-a-diff/contracts/files/strict';
import { checkWrite } from '@once-upon-a-diff/foundation/shared-files';
import { appendBacklogEvent } from '@once-upon-a-diff/adapters/stores/backlog-file';
import { withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import type { LedgerAgent } from '../../records/agents/ledger.ts';
import type { CardLookup } from '../../records/agents/registry/index.ts';
import { isClosed, isDropped, isLanded, isListed } from './card-state.ts';
import { backlogEventsIn, foldBacklogEvents } from './fold.ts';
import { archiveNotes, finishParkedRuns } from './landed-cleanup.ts';
import { attachEvent, dropEvent, reopenEvent, startEvent } from './store-lifecycle.ts';
import { afterEvent, flagEvent, holdEvent, moveEvent, somedayEvent } from './store-marks.ts';
import { byName, findItem, pastTime } from './store-checks.ts';
import { addEvent, doneEvent, editEvent, linkEvent } from './store-writes.ts';
import type { CardEvent } from './store-writes.ts';
import type { BacklogItem } from './types.ts';
import type {
  AddInput,
  BacklogStorage,
  DoneInput,
  EditInput,
  LinkInput,
  MoveTo,
} from './inputs.ts';

/** The items in <home>/backlog.jsonl. */
export class BacklogStore implements BacklogStorage {
  readonly file: string;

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

  private append(event: CardEvent, stamp: string = new Date().toISOString()): void {
    // the line is stamped with its time as it is appended (`at` is a backfilled card's own); the check sees the same
    checkWrite(this.file, { ...event, at: stamp }, readBacklogEvent, strictBacklogEvent);
    appendBacklogEvent(this.file, event, stamp);
  }

  private find(id: string): BacklogItem {
    return findItem(this.items(), id);
  }

  private write(id: string, event: CardEvent | null): BacklogItem {
    if (event) {
      this.append(event);
    }
    return this.find(id);
  }

  add(input: AddInput): BacklogItem {
    const event = addEvent(input, this.items());
    this.append(event, input.at ? pastTime(input.at) : undefined);
    return this.find(event.id);
  }

  /**
   * Writes facts learned about a card onto it (ADR-29), only the ones that differ from what it has (nothing is appended when
   * none does). A card that is dropped or landed takes none: the item comes back as it was.
   */
  link(id: string, input: LinkInput): BacklogItem {
    return this.write(id, linkEvent(this.find(id), input));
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
      if (isListed(this.find(id))) {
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

  /**
   * Changes an open card's title, note or repo, appending only what differs from now (nothing appended when nothing does).
   * A started, done or dropped item is refused, except that a started card that has not landed takes its story (a repair).
   */
  edit(id: string, input: EditInput, who?: string | null): BacklogItem {
    return this.write(id, editEvent(this.find(id), input, who));
  }

  /** Records that a started item's work landed (deploy-local.sh, or the board seeing its PR merge), with the sha it landed as when known. */
  done(id: string, input: DoneInput = {}): BacklogItem {
    this.append(doneEvent(this.find(id), input));
    const landed = this.find(id);
    finishParkedRuns(this.home, id, landed.landed_sha ?? null);
    archiveNotes(this.home, landed, this.items());
    return landed;
  }

  /** Puts the card on hold, with the reason when given (or releases it): paused, its work still counts. A closed card has none to hold. */
  hold(id: string, held: boolean, who?: string | null, reason?: string | null): BacklogItem {
    return this.write(id, holdEvent(this.find(id), held, who, reason));
  }

  /** Records that the card's critic is skipped (or clears that): a built card with no passing critic is then Ready, not Agent checks. */
  skipCritic(id: string, skipped: boolean, who?: string | null): BacklogItem {
    return this.write(id, flagEvent('skip_critic', this.find(id), skipped, who));
  }

  /** Marks the card as waiting for another card (or clears the mark with null). Refused for itself, an unknown card and a cycle. */
  after(id: string, other: string | null, who?: string | null): BacklogItem {
    return this.write(id, afterEvent(this.find(id), other, this.items(), who));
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
    return this.write(id, somedayEvent(this.find(id), aside, who, agents));
  }

  move(id: string, where: MoveTo, who?: string | null): BacklogItem {
    this.find(id);
    return this.write(id, moveEvent(id, where, who, this.items()));
  }

  /** Marks the card as research (no code), or clears that: its research run's done hand-back then lands it. */
  research(id: string, marked: boolean, who?: string | null): BacklogItem {
    return this.write(id, flagEvent('research', this.find(id), marked, who));
  }

  start(
    id: string,
    input: { branch: string; repo?: string | null; by?: string | null },
  ): BacklogItem {
    return this.write(id, startEvent(this.find(id), input));
  }

  /**
   * Records the card's link to its work (ADR-25): the repo and branch its runs work on. One append under the lock, none when the card
   * already has exactly this one. A dropped card takes none.
   */
  attach(id: string, input: { repo: string; branch: string; by?: string | null }): BacklogItem {
    return withLock(this.file, () => this.write(id, attachEvent(this.find(id), input)));
  }

  /** `closedAt`: when GitHub closed the card's PR unmerged (`dropped_at` is that time); a time that does not parse, or is in the future, is ignored like a merge time. */
  drop(id: string, who?: string | null, closedAt?: string | null): BacklogItem {
    this.find(id);
    return this.write(id, dropEvent(id, who, closedAt));
  }

  /** Puts a dropped item back as it was before its latest drop (state, attach, start, hold, someday, the old `dropped_at`); an item that is not dropped is returned as it is. */
  undrop(id: string, who?: string | null): BacklogItem {
    if (!isDropped(this.find(id))) {
      return this.find(id);
    }
    return this.write(id, { op: 'undrop', id, by: byName(who) });
  }

  unlink(id: string, worktree: string, who?: string | null): BacklogItem {
    const item = this.find(id);
    return this.write(
      id,
      item.worktree === worktree && !isClosed(item)
        ? { op: 'unlink', id, worktree, by: byName(who) }
        : null,
    );
  }

  /** Brings a dropped item back as an open one, with the same id (so an id a registry event or a log line names still means it). */
  reopen(id: string, who?: string | null): BacklogItem {
    return this.write(id, reopenEvent(this.find(id), who));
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

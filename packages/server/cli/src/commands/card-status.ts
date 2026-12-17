import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { archivedCards } from '@once-upon-a-diff/state/queues/backlog/archive';
import { archivedAgents } from '@once-upon-a-diff/state/records/agents/archive';
import { COLUMN_LABELS, PHASE_ROWS, runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import {
  readyFactsFromFiles,
  type FileReadyFacts,
} from '@once-upon-a-diff/core/features/cards/ready-facts';
import {
  liveWrites,
  runRegistry,
  trustedLiveness,
} from '@once-upon-a-diff/core/features/runs/service';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { isOnHold, isSomeday } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { localStories } from '@once-upon-a-diff/core/features/review/story-lists';
import type { InboxLocalStory } from '@once-upon-a-diff/contracts/types';
import { isStoryOfCard } from '@once-upon-a-diff/core/features/cards/released';
import { fileColumnOf, fileSettingsOf } from '@once-upon-a-diff/core/features/cards/card-column';

/** What `card status` reports on: the stored card, its runs and the run-decided phase. */
export async function statusOf(home: string, id: string) {
  // a run whose session is gone is closed first, so the column below is the stored one (the board shows the same)
  const registry = runRegistry(home);
  registry.sweep({
    ...(await trustedLiveness(home)),
    lastWrite: await liveWrites(home, registry.agents()),
  });
  const agents = registry.agents();
  const store = new BacklogStore(home);
  // the stored record (ADR-29): a card an agent made is stored under its id, hidden from the lists until adopted
  const stored = store.items().find((one) => one.id === id);
  // a card or runs that `once-upon compact` moved to the archive: the board never has them, status says so
  const archivedItem = stored ? undefined : archivedCards(home).find((one) => one.id === id);
  const item = stored ?? archivedItem;
  if (!item) {
    throw new Error(`no card ${id}`);
  }
  const runs = runsOf(item, agents);
  const archivedRuns = runsOf(item, archivedAgents(home));
  if (archivedItem) {
    return {
      item,
      stored,
      runs,
      archivedRuns,
      archivedCard: true,
      approvedVia: null,
      phase: undefined,
      shipsAfter: undefined,
      ready: undefined,
      board: undefined,
    };
  }
  const items = store.items();
  const stories = localStories(new StoryStore({ home }));
  const nowMs = Date.now();
  const ready = readyFactsFromFiles(home, item, runs);
  const { phase, board, waitsFor, held } = fileColumnOf({
    settings: fileSettingsOf(home),
    item,
    items,
    runs,
    agents,
    stories,
    ready,
    nowMs,
  });
  return {
    item,
    stored,
    runs,
    archivedRuns,
    archivedCard: false,
    approvedVia: approvedViaOf(stories, item),
    shipsAfter: waitsFor && !held ? waitsFor.title : undefined,
    phase,
    ready,
    board,
  };
}

export type Status = Awaited<ReturnType<typeof statusOf>>;

function runJson(run: LedgerAgent) {
  return {
    id: agentKey(run),
    run: run.run,
    kind: run.kind,
    state: run.state,
    started: run.started?.toISOString() ?? null,
    ended: run.ended?.toISOString() ?? null,
  };
}

/** `push` when the card's approved local story was approved by a push, else null. */
const approvedViaOf = (stories: InboxLocalStory[], item: BacklogItem): 'push' | null =>
  stories.find((story) => story.approved_at && isStoryOfCard(story, item))?.approved_via ?? null;

const itemFields = (item: BacklogItem) => ({
  id: item.id,
  title: item.title,
  state: item.state,
  repo: item.repo,
  branch: item.branch,
  hold: isOnHold(item),
  hold_reason: item.hold_reason ?? null,
  someday: isSomeday(item),
});

function recordFields(stored: BacklogItem | undefined) {
  if (!stored) {
    return { source: null, worktree: null, pr: null, story: null, session: null };
  }
  return {
    source: stored.source ?? null,
    worktree: stored.worktree ?? null,
    pr: stored.pr ?? null,
    story: stored.story ?? null,
    session: stored.session ?? null,
  };
}

function columnFields({ phase, board }: Pick<Status, 'phase' | 'board'>) {
  return {
    column: phase?.column ?? null,
    board_column: board?.column ?? null,
    column_label: board ? COLUMN_LABELS[board.column] : null,
    board_detail: board?.detail ?? null,
  };
}

function readyField(ready: FileReadyFacts | undefined) {
  return ready
    ? {
        pr: ready.facts.pr,
        pr_number: ready.prNumber,
        pushed: ready.facts.pushed,
        unpushed: ready.unpushed,
        answered_at: ready.answeredAt ? new Date(ready.answeredAt).toISOString() : null,
      }
    : null;
}

function ruleFields(phase: Status['phase']) {
  return {
    row: phase?.row ?? null,
    rule: phase ? PHASE_ROWS[phase.row] : null,
    tried: phase?.tried ?? false,
    findings: phase?.findings ?? null,
  };
}

export function statusJson(found: Status): string {
  const { item, stored, runs, archivedRuns, archivedCard, approvedVia, phase, shipsAfter } = found;
  return JSON.stringify(
    {
      ...itemFields(item),
      ...recordFields(stored),
      ...columnFields(found),
      approved_via: approvedVia,
      ready: readyField(found.ready),
      ...ruleFields(phase),
      ships_after: shipsAfter ?? null,
      archivedCard,
      runs: runs.map(runJson),
      archivedRuns: archivedRuns.map(runJson),
    },
    null,
    2,
  );
}

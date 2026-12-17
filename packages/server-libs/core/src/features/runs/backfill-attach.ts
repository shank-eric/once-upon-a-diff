/*
 * `once-upon card backfill --attach`: records the link (`attach`, ADR-25) of each card the board used to join by a guess. A card with no
 * recorded link that has a run naming it, or landed, or has a PR, gets the repo and branch it already records (`item.branch`: dispatch
 * works on the card's own branch), else the latest run's recorded branch. Two kinds of card are listed, not attached, because nothing
 * recorded says what they are attached to: a card with such a sign and no branch anywhere, and an open card with a branch that has a
 * local story told on it but no run naming the card (it may be that story's work, or not: a person decides with `backlog branch`).
 * Safe to repeat (a linked card is skipped). A dry run is the default: it prints, for each card, what it would attach and the work card
 * it would ride on, and each listed card with the reason; `write` records the attaches.
 */
import { REPO_RE, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { CARD_BRANCH_RE } from '@once-upon-a-diff/terms/patterns';
import {
  isDropped,
  isLanded,
  isAttached,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';

/** One card the backfill attaches (or, in a dry run, would): its place and the work card it would ride on. */
export interface AttachPlan {
  id: string;
  repo: string;
  branch: string;
  /** the work card it rides on: its PR's own card when it has a PR, else the work card on the branch */
  ridesOn: string;
}

export interface AttachCounts {
  /** the cards attached (or, in a dry run, that would be) */
  plans: AttachPlan[];
  /** cards left for a person (`once-upon backlog branch ID BRANCH`), with why */
  listed: { id: string; reason: string }[];
}

/** Whether a run records a place a card's work can be on: a repo and a work branch (never a default branch). */
const hasWorkPlace = (run: LedgerAgent): boolean =>
  !!run.repo &&
  REPO_RE.test(run.repo) &&
  isFeatureBranch(run.branch) &&
  CARD_BRANCH_RE.test(run.branch);

/** The latest run's recorded repo and branch, a work branch only. */
function latestRunPlace(runs: LedgerAgent[]): { repo: string; branch: string } | null {
  const run = [...runs].reverse().find(hasWorkPlace);
  return run ? { repo: run.repo as string, branch: run.branch as string } : null;
}

/** Where a card with no recorded link is attached: its own repo and branch, else its latest run's. */
function placeOf(item: BacklogItem, runs: LedgerAgent[]): { repo: string; branch: string } | null {
  if (item.repo && item.branch) {
    return { repo: item.repo, branch: item.branch };
  }
  const run = latestRunPlace(runs);
  return run && (item.repo ? { repo: item.repo, branch: run.branch } : run);
}

/** Whether something recorded says the card has work: a run names it, its work landed, or it has a PR. */
const hasWork = (item: BacklogItem, runs: LedgerAgent[]): boolean =>
  runs.length > 0 || isLanded(item) || !!item.pr;

const ridesOnOf = (item: BacklogItem, branch: string): string =>
  item.pr ? `PR #${item.pr}'s work card (none if that PR is closed)` : `the work card on ${branch}`;

/** Whether a local story is told on the card's repo and branch. */
function storyOnBranch(item: BacklogItem, stories: ReturnType<StoryStore['list']>): boolean {
  return stories.some(
    (story) =>
      story.kind === 'local' &&
      story.branch === item.branch &&
      (!story.repo || !item.repo || sameRepo(story.repo, item.repo)),
  );
}

/** What one card adds to the counts: a listed line, a plan (and the write), or nothing. */
function backfillOne(
  item: BacklogItem,
  ofCard: ReturnType<typeof readAgents>['agents'],
  ctx: {
    store: BacklogStore;
    stories: ReturnType<StoryStore['list']>;
    write: boolean;
    counts: AttachCounts;
  },
): void {
  const { store, stories, write, counts } = ctx;
  if (!hasWork(item, ofCard)) {
    if (item.branch && storyOnBranch(item, stories)) {
      counts.listed.push({
        id: item.id,
        reason: `a story is told on ${item.branch} but no run names this card: if it is that story's work, once-upon backlog branch ${item.id} ${item.branch}`,
      });
    }
    return;
  }
  const place = placeOf(item, ofCard);
  if (!place) {
    counts.listed.push({ id: item.id, reason: 'work and no branch recorded' });
    return;
  }
  counts.plans.push({ id: item.id, ...place, ridesOn: ridesOnOf(item, place.branch) });
  if (write) {
    store.attach(item.id, { ...place, by: 'backfill' });
  }
}

const isSkipped = (item: BacklogItem): boolean =>
  isDropped(item) || !!item.research || isAttached(item);

export function backfillAttach(
  home: string,
  { write = false }: { write?: boolean } = {},
): AttachCounts {
  const store = new BacklogStore(home);
  const { agents } = readAgents(home);
  const runs = agents.flatMap((agent) => [...(agent.earlier ?? []), agent]);
  const stories = new StoryStore({ home }).list();
  const counts: AttachCounts = { plans: [], listed: [] };
  for (const item of store.items()) {
    if (!isSkipped(item)) {
      backfillOne(
        item,
        runs.filter((run) => run.card === item.id),
        { store, stories, write, counts },
      );
    }
  }
  return counts;
}

/** The report: a header with the counts, a line a card to attach (and what it rides on), a line a listed card with why. */
export function attachLines(counts: AttachCounts, write: boolean): string[] {
  const { plans, listed } = counts;
  return [
    `${write ? 'attached' : 'would attach (a dry run: --write records them)'} ${plans.length} cards; ${listed.length} listed, not attached`,
    ...plans.map((plan) => `  ${plan.id}: ${plan.repo} ${plan.branch}, rides on ${plan.ridesOn}`),
    ...listed.map((one) => `  ${one.id}: listed, ${one.reason}`),
  ];
}

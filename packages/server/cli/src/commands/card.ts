/*
 * `once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]]`: stores the cards the registry's runs made before ADR-29 (the `ic_` ids), and with
 * `--cardless` gives the recent runs that name no card one each (core/src/features/runs/backfill.ts).
 * `once-upon card link ID`: writes a fact onto a stored card (ADR-29): its PR (confirmed against GitHub's head branch), story, branch
 * or worktree. `once-upon card status ID`: where a card stands and the rule that put it there. It reads the files only (ADR-15: the CLI never
 * calls the bridge, and `board` is not its to import), so the rule it prints is the run-decided one, the row of the table
 * `cardPhase` reads (state/src/queues/backlog/phase/index.ts, ADR-25), with the card's own facts and its runs. The board's columns/index.ts
 * may move the card further by its PR, its story review and its sessions; the page has the final column.
 */
import { prHeadBranch } from '@once-upon-a-diff/foundation/gh';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import {
  attachLines,
  backfillAttach,
  backfillCards,
  backfillLine,
  BACKFILL_DAYS,
} from '@once-upon-a-diff/core/features/runs/service';
import { out } from '../output.ts';
import { settle } from './card-settle.ts';
import { statusOf, statusJson } from './card-status.ts';
import { statusText } from './card-status-text.ts';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';

const USAGE =
  'usage: once-upon card status ID [--json] | once-upon card link ID [--pr N] [--story ID] [--branch B] [--worktree PATH] | once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]] | once-upon card settle [--rule R,...] [--write | --undo]';

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** `--pr N`: a PR number, or none. */
function typedPrNumber(opts: CliOpts): number | null {
  const typed = text(opts.pr);
  if (typed === null) {
    return null;
  }
  const pr = Number(typed);
  if (!(Number.isInteger(pr) && pr > 0)) {
    throw new Error('--pr must be a PR number');
  }
  return pr;
}

/** The PR's head branch, which must fit the card and any typed --branch: a PR is another card's when it is on a different branch. */
async function headOfPr(item: BacklogItem, pr: number, typedBranch: string | null) {
  if (!item.repo) {
    throw new Error(
      `${item.id} has no repo: once-upon backlog edit ${item.id} --repo owner/name first`,
    );
  }
  const head = await prHeadBranch(item.repo, pr);
  if (!head) {
    throw new Error(`#${pr} in ${item.repo} has no head branch`);
  }
  if (typedBranch && typedBranch !== head) {
    throw new Error(
      `#${pr} is on ${head}, not ${typedBranch}: --branch must be the PR's head branch`,
    );
  }
  if (item.branch && item.branch !== head) {
    throw new Error(`#${pr} is on ${head}, not ${item.branch}: it is another card's PR`);
  }
  return head;
}

function assertBranchFits(item: BacklogItem, typedBranch: string | null) {
  // a card's branch moves with its runs: backlog branch does both, so link never rewrites one
  if (typedBranch && item.branch && typedBranch !== item.branch) {
    throw new Error(
      `${item.id} is on ${item.branch}: once-upon backlog branch ${item.id} ${typedBranch} moves it, and its runs`,
    );
  }
}

function branchToLink(
  item: BacklogItem,
  typedBranch: string | null,
  pr: number | null,
  head: string | null,
) {
  if (pr === null) {
    return typedBranch;
  }
  return item.branch ? null : head;
}

const linkedFacts = (linked: BacklogItem) =>
  [
    linked.pr && `pr #${linked.pr}`,
    linked.story && `story ${linked.story}`,
    linked.branch && `branch ${linked.branch}`,
    linked.worktree && `worktree ${linked.worktree}`,
  ].filter(Boolean);

/** `card link`: the facts typed are written onto the stored card, once. A PR is checked: GitHub's head branch for it must be the card's branch (or give the card one). */
async function link(home: string, id: string, opts: CliOpts) {
  const store = new BacklogStore(home);
  const item = store.items().find((one) => one.id === id);
  if (!item) {
    throw new Error(`no card ${id}`);
  }
  const pr = typedPrNumber(opts);
  const typedBranch = text(opts.branch);
  assertBranchFits(item, typedBranch);
  // a PR gives the card its head branch, unless the card has one already
  const head = pr === null ? null : await headOfPr(item, pr, typedBranch);
  const linked = store.link(id, {
    pr,
    story: text(opts.story),
    branch: branchToLink(item, typedBranch, pr, head),
    worktree: text(opts.worktree),
    by: text(opts.by),
  });
  return out(`${id} linked: ${linkedFacts(linked).join(', ') || 'nothing to link'}`);
}

/** `card backfill`: the counts of what was (or, with --dry-run, would be) written. */
function backfill(home: string, opts: CliOpts) {
  const days = opts.days === undefined ? BACKFILL_DAYS : Number(opts.days);
  if (!(days >= 0)) {
    throw new Error('--days takes a number of days, 0 or more');
  }
  const dryRun = opts['dry-run'] === true;
  if (opts.attach === true) {
    const write = opts.write === true && !dryRun;
    return out(attachLines(backfillAttach(home, { write }), write).join('\n'));
  }
  const counts = backfillCards(home, { dryRun, cardless: opts.cardless === true, days });
  return out(backfillLine(counts, dryRun));
}

async function status(home: string, id: string, opts: CliOpts) {
  const found = await statusOf(home, id);
  return out(opts.json ? statusJson(found) : statusText(home, found));
}

/** `card VERB ID`: one function per verb. */
const VERBS: Record<string, (home: string, id: string, opts: CliOpts) => Promise<unknown>> = {
  link,
  status,
};

async function card(home: string, _cfg: Config, opts: CliOpts) {
  const [verb, id] = opts._ || [];
  if (verb === 'backfill' && !id) {
    return backfill(home, opts);
  }
  if (verb === 'settle' && !id) {
    return settle(home, opts);
  }
  if (!id || !Object.hasOwn(VERBS, verb ?? '')) {
    throw new Error(USAGE);
  }
  return VERBS[verb](home, id, opts);
}

export const cardCommands: Command[] = [
  {
    name: 'card',
    subs: ['status', 'link', 'backfill', 'settle'],
    usage: [
      "  once-upon card link ID [--pr N] [--story ID] [--branch B] [--worktree PATH]       writes a fact learned about a stored card onto it (the PR is checked against GitHub's head branch)",
      '  once-upon card backfill [--dry-run] [--days N] [--cardless | --attach [--write]]                       stores the cards of the runs made before stored cards (`ic_` ids); --cardless also gives each recent cardless run (open, or ended in the last N days, 7) a card of its agent, which moves it on the board; --attach is a dry run unless --write: it prints each card with runs, a PR or a landing and no recorded link (ADR-25) with the branch it would attach and the work card it would ride on, and lists the cards it will not attach (no branch; or a story told on its branch with no run naming it) with why',
      '  once-upon card settle [--rule C4,C5,C3,C1,C2,worktree] [--write | --undo]           a dry run unless --write (which needs --rule): closes the stored cards of agents, sessions, PRs and stories that nothing else will, by five rules (C4 its PR ended, C5 a duplicate of a landed card, C3 its branch is settled, C1 a finished helper record, C2 it never ran), and clears stored worktree paths (rule worktree: git no longer lists the folder and it is gone, or it is a main checkout; closes no card, not journaled, not undone); lists each card with its rule, and the offered ones no rule closes. --write journals first; --undo restores',
      '  once-upon card status ID [--json]                                                where a card stands and the rule that put it there (the run-decided row of ADR-25; the board page has the final column)',
    ],
    run: card,
  },
];

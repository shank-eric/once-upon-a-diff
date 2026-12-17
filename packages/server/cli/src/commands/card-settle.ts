/*
 * `once-upon card settle [--rule C4,C5,C3,C1,C2,worktree] [--write | --undo]`: closes the stored cards an agent, session, PR or story made that nothing else
 * will (core/src/features/cards/settle-sweep.ts, rules in state/src/queues/backlog/settle.ts). A dry run unless --write, which needs the rules
 * named and journals first; --undo puts back every card the journal says was dropped. It asks origin and GitHub (read only) for the cards it needs.
 */
import {
  originBranchNames,
  planSettle,
  closings,
  settleLines,
  type SettleDeps,
  type SettlePlan,
} from '@once-upon-a-diff/core/features/cards/settle-sweep';
import { undoSettle, writeSettle } from '@once-upon-a-diff/core/features/cards/settle-write';
import {
  WORKTREE_RULE,
  planWorktreePaths,
  type PathRow,
  worktreePathLines,
  writeWorktreePaths,
} from '@once-upon-a-diff/core/features/cards/settle-paths';
import { storySettled } from '@once-upon-a-diff/core/features/cards/branch-settled';
import { ghMergedCheck } from '@once-upon-a-diff/core/features/review/merged-pr';
import { liveSessionIds } from '@once-upon-a-diff/core/orchestration/bridge/compact-logs';
import { checkoutFor, repoOfCheckout, seenCheckouts } from '@once-upon-a-diff/foundation/repos';
import { sameRepo } from '@once-upon-a-diff/terms/ids';
import { RUN_ARCHIVE_DAYS } from '@once-upon-a-diff/terms/retention';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import {
  isSettleRule,
  SETTLE_RULES,
  type SettleRule,
} from '@once-upon-a-diff/state/queues/backlog/settle';
import { out } from '../output.ts';
import type { CliOpts } from '../types.ts';

export const SETTLE_USAGE =
  'usage: once-upon card settle [--rule C4,C5,C3,C1,C2,worktree] [--write | --undo]  (a dry run unless --write; --write needs --rule)';

function realSettleDeps(home: string): SettleDeps {
  const stories = new StoryStore({ home });
  const onDisk = new Set(stories.dirs().map((one) => one.id));
  return {
    agents: () => readAgents(home).agents,
    liveSessions: () => liveSessionIds(home),
    checkoutOf: (repo) => checkoutFor(home, repo),
    checkoutsOf: (repo) => checkoutsOf(home, repo),
    remoteNames: originBranchNames,
    checkMerged: ghMergedCheck,
    storyBlocks: (item) => !!item.story && onDisk.has(item.story) && !storySettled(item, stories),
  };
}

function checkoutsOf(home: string, repo: string | null | undefined): string[] {
  const first = checkoutFor(home, repo);
  const others = repo
    ? seenCheckouts(home).filter((dir) => dir !== first && sameRepo(repoOfCheckout(dir), repo))
    : [];
  return [...(first ? [first] : []), ...others];
}

interface NamedRules {
  rules: SettleRule[];
  /** the `worktree` rule, which clears a stored path and closes no card */
  worktree: boolean;
  named: boolean;
}

const isWorktreeRule = (one: string) => one.toLowerCase() === WORKTREE_RULE;

function namedRules(opts: CliOpts): NamedRules {
  if (opts.rule === undefined) {
    return { rules: [], worktree: false, named: false };
  }
  const named = typeof opts.rule === 'string' ? opts.rule.split(',').map((one) => one.trim()) : [];
  const unknown = named.filter((one) => !isSettleRule(one.toUpperCase()) && !isWorktreeRule(one));
  if (!named.length || unknown.length) {
    throw new Error(
      `--rule takes ${[...SETTLE_RULES, WORKTREE_RULE].join(', ')} (comma-separated)${unknown.length ? `, not ${unknown.join(', ')}` : ''}`,
    );
  }
  return {
    rules: named
      .filter((one) => !isWorktreeRule(one))
      .map((one) => one.toUpperCase() as SettleRule),
    worktree: named.some(isWorktreeRule),
    named: true,
  };
}

const cards = (count: number) => `${count} card${count === 1 ? '' : 's'}`;

function undo(home: string, rules: SettleRule[]) {
  const { undone, left } = undoSettle(home, rules.length ? rules : undefined);
  return out([`put back ${cards(undone.length)}`, ...undone, ...left].join('\n'));
}

const UNDO_LIMIT = `--undo puts back a drop exactly until once-upon compact archives the card's runs (${RUN_ARCHIVE_DAYS} days after it closed)`;

const notUndone = (count: number) =>
  `${cards(count)} marked done by C4 (a merged PR) ${count === 1 ? 'is' : 'are'} not undone by --undo`;

const dryRun = (plan: SettlePlan | null, rows: PathRow[] | null) =>
  [
    ...(plan ? settleLines(plan, false) : []),
    ...(plan
      ? [notUndone(closings(plan).filter((one) => one.outcome.action === 'done').length)]
      : []),
    ...(rows ? worktreePathLines(rows) : []),
    `a dry run: nothing was written (--write --rule R closes the cards of a rule, or clears the paths of worktree; ${UNDO_LIMIT})`,
  ].join('\n');

async function sweep(home: string, named: NamedRules, write: boolean) {
  const deps = realSettleDeps(home);
  const { rules } = named;
  const plan =
    !named.named || rules.length
      ? await planSettle(home, deps, rules.length ? rules : SETTLE_RULES)
      : null;
  const rows = !named.named || named.worktree ? await planWorktreePaths(home, deps) : null;
  if (!write) {
    return out(dryRun(plan, rows));
  }
  return out(
    [
      ...(plan ? writeCards(home, plan, rules, deps) : []),
      ...(rows ? writePaths(home, rows, deps) : []),
    ].join('\n'),
  );
}

function writeCards(home: string, plan: SettlePlan, rules: SettleRule[], deps: SettleDeps) {
  const done = writeSettle(home, plan, rules, deps);
  const restored = done.restored.length ? `, put back ${done.restored.length} a run opened on` : '';
  return [
    `closed ${cards(done.written)}, skipped ${done.skipped}${restored}`,
    notUndone(done.markedDone),
    `journal: card-settle.journal.json in the home (once-upon card settle --undo puts the dropped ones back; ${UNDO_LIMIT})`,
  ];
}

function writePaths(home: string, rows: PathRow[], deps: SettleDeps) {
  const done = writeWorktreePaths(home, rows, deps);
  return [
    `cleared ${done.cleared} worktree path${done.cleared === 1 ? '' : 's'}, skipped ${done.skipped} (not journaled: --undo does not bring a path back)`,
  ];
}

export async function settle(home: string, opts: CliOpts) {
  const named = namedRules(opts);
  if (opts.write === true && opts.undo === true) {
    throw new Error(SETTLE_USAGE);
  }
  if (opts.undo === true) {
    if (named.worktree) {
      throw new Error('--undo does not take worktree: a cleared path is not journaled');
    }
    return undo(home, named.rules);
  }
  if (opts.write === true && !named.named) {
    throw new Error(
      `--write needs --rule: name the rules to write (${[...SETTLE_RULES, WORKTREE_RULE].join(', ')}). A dry run first shows each rule's cards.`,
    );
  }
  return sweep(home, named, opts.write === true);
}

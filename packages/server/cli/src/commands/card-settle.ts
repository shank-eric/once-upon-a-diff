/*
 * `once-upon card settle [--rule C4,C5,C3,C1,C2] [--write | --undo]`: closes the stored cards an agent, session, PR or story made that nothing else
 * will (core/src/features/cards/settle-sweep.ts, rules in state/src/queues/backlog/settle.ts). A dry run unless --write, which needs the rules
 * named and journals first; --undo puts back every card the journal says was dropped. It asks origin and GitHub (read only) for the cards it needs.
 */
import {
  originBranchNames,
  planSettle,
  closings,
  settleLines,
  type SettleDeps,
} from '@once-upon-a-diff/core/features/cards/settle-sweep';
import { undoSettle, writeSettle } from '@once-upon-a-diff/core/features/cards/settle-write';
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
  'usage: once-upon card settle [--rule C4,C5,C3,C1,C2] [--write | --undo]  (a dry run unless --write; --write needs --rule)';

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

function namedRules(opts: CliOpts): SettleRule[] {
  if (opts.rule === undefined) {
    return [];
  }
  const named =
    typeof opts.rule === 'string'
      ? opts.rule.split(',').map((one) => one.trim().toUpperCase())
      : [];
  const unknown = named.filter((one) => !isSettleRule(one));
  if (!named.length || unknown.length) {
    throw new Error(
      `--rule takes ${SETTLE_RULES.join(', ')} (comma-separated)${unknown.length ? `, not ${unknown.join(', ')}` : ''}`,
    );
  }
  return named as SettleRule[];
}

const cards = (count: number) => `${count} card${count === 1 ? '' : 's'}`;

function undo(home: string, rules: SettleRule[]) {
  const { undone, left } = undoSettle(home, rules.length ? rules : undefined);
  return out([`put back ${cards(undone.length)}`, ...undone, ...left].join('\n'));
}

const UNDO_LIMIT = `--undo puts back a drop exactly until once-upon compact archives the card's runs (${RUN_ARCHIVE_DAYS} days after it closed)`;

const notUndone = (count: number) =>
  `${cards(count)} marked done by C4 (a merged PR) ${count === 1 ? 'is' : 'are'} not undone by --undo`;

async function sweep(home: string, rules: SettleRule[], write: boolean) {
  const deps = realSettleDeps(home);
  const plan = await planSettle(home, deps, rules.length ? rules : SETTLE_RULES);
  if (!write) {
    return out(
      [
        ...settleLines(plan, false),
        notUndone(closings(plan).filter((one) => one.outcome.action === 'done').length),
        `a dry run: nothing was written (--write --rule R closes the cards of a rule; ${UNDO_LIMIT})`,
      ].join('\n'),
    );
  }
  const done = writeSettle(home, plan, rules, deps);
  const restored = done.restored.length ? `, put back ${done.restored.length} a run opened on` : '';
  return out(
    [
      `closed ${cards(done.written)}, skipped ${done.skipped}${restored}`,
      notUndone(done.markedDone),
      `journal: card-settle.journal.json in the home (once-upon card settle --undo puts the dropped ones back; ${UNDO_LIMIT})`,
    ].join('\n'),
  );
}

export async function settle(home: string, opts: CliOpts) {
  const rules = namedRules(opts);
  if (opts.write === true && opts.undo === true) {
    throw new Error(SETTLE_USAGE);
  }
  if (opts.undo === true) {
    return undo(home, rules);
  }
  if (opts.write === true && !rules.length) {
    throw new Error(
      `--write needs --rule: name the rules to write (${SETTLE_RULES.join(', ')}). A dry run first shows each rule's cards.`,
    );
  }
  return sweep(home, rules, opts.write === true);
}

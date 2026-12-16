import path from 'node:path';
import { fileNamesIn } from '@once-upon-a-diff/adapters/stores/fs/files';
import { backfillCards } from '../../../features/runs/service.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import {
  cardBranchProblems,
  cardRunProblems,
  duplicateCardProblems,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import {
  isWorktreesFolder,
  openRunWorktreeProblems,
} from '@once-upon-a-diff/state/queues/backlog/worktree-check';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { checkoutFor, seenCheckoutRepos, seenCheckouts } from '@once-upon-a-diff/foundation/repos';
import {
  commitOf,
  defaultBranchBases,
  defaultBranchRefOf,
  isAncestor,
  isCherryPicked,
} from '@once-upon-a-diff/adapters/git';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { recordedTips } from '@once-upon-a-diff/state/queues/backlog/landing';
import {
  closedCardRunProblems,
  landedOpenProblems,
  prWithoutBranchProblems,
  sharedBranchProblems,
  sharedPrProblems,
  sharedStoryProblems,
} from '@once-upon-a-diff/state/queues/backlog/invariants';
import { repoProblems, type RepoUse } from '../doctor-joins.ts';
import { isDropped } from '@once-upon-a-diff/state/queues/backlog/card-state';
import { type Check, type Finding, firstFive, lookAt } from './finding.ts';

/** Every run is a run of one card, and says nothing the card does not (ADR-25); one piece of work is one card. */
export const backlogCheck: Check = ({ home, items, agents }) => {
  const now = Date.now();
  const runs = [
    ...cardRunProblems(
      items(),
      agents(),
      now,
      new Set(new BacklogStore(home).items().map((item) => item.id)),
    ),
    ...cardBranchProblems(items(), agents()),
    ...openRunWorktreeProblems(items(), agents()),
  ];
  // a backlog card and an implicit card on one repo and branch are a pair to merge by hand
  const duplicates = duplicateCardProblems(items(), agents(), new BacklogStore(home).items());
  // the runs made before stored cards (ADR-29): their `ic_` cards, and the recent runs with no card, are what `card backfill` stores
  const stray = backfillCards(home, { dryRun: true });
  const cardless = backfillCards(home, { dryRun: true, cardless: true });
  const unstored = stray.added || cardless.moved;
  return [
    lookAt(
      'Card runs',
      runs,
      'every run names a card that holds, every started card has a branch, and an open run’s worktree exists',
    ),
    {
      level: unstored ? 'WARN' : 'PASS',
      name: 'Stored cards',
      detail: unstored
        ? `${stray.added} ic_ ids on runs have no stored card, ${cardless.moved} recent cardless runs name none`
        : 'every ic_ id on a run has a stored card, and no recent run is without one',
      fix: unstored
        ? 'Run: once-upon card backfill [--cardless] (--dry-run says what it would write; --cardless moves runs on the board)'
        : null,
    },
    lookAt(
      'Duplicate cards',
      duplicates,
      'no backlog card duplicates the implicit card on its branch',
      {
        fix: 'Run the drop --into it names: it moves the runs onto the card you keep and drops the other. Doctor never merges',
      },
    ),
  ];
};

/**
 * The facts that hold between cards, runs and the default branch (state's invariants.ts): one open card per branch and per story,
 * no open card whose work is in the default branch, no open run on a closed card. They look at every stored card, whoever made
 * it. Doctor only reports: what to do with a pair is the person's call.
 */
export const cardInvariantsCheck: Check = ({ home, agents }) => {
  const items = new BacklogStore(home).items();
  const tips = recordedTips(new AgentRegistry(home).events());
  const defaults = new Map<string, string[]>();
  const basesIn = (checkout: string): string[] => {
    if (!defaults.has(checkout)) {
      const found = defaultBranchRefOf(checkout);
      defaults.set(checkout, found ? defaultBranchBases(found) : []);
    }
    return defaults.get(checkout)!;
  };
  const checkouts = new Map<string | null, string | null>();
  const checkoutOf = (card: { repo: string | null }): string | null => {
    if (!checkouts.has(card.repo)) {
      checkouts.set(card.repo, checkoutFor(home, card.repo));
    }
    return checkouts.get(card.repo)!;
  };
  // the recorded tip, and (on a feature branch) the branch's tip, which an amend moves past the recorded one; a card with no tip has no checkout read
  const tipsOf = (card: { id: string; repo: string | null; branch: string | null }): string[] => {
    const recorded = tips.get(card.id);
    const checkout = recorded ? checkoutOf(card) : null;
    if (!recorded || !checkout) {
      return [];
    }
    const branchTip = isFeatureBranch(card.branch) ? commitOf(checkout, card.branch) : null;
    return [recorded, branchTip].filter((sha): sha is string => !!sha);
  };
  // deploy-local cherry-picks, so work has landed when the default branch has the commit or a cherry-pick of it
  const inDefault = (card: { repo: string | null }, sha: string): boolean => {
    const checkout = checkoutOf(card);
    return (
      !!checkout &&
      basesIn(checkout).some(
        (base) => isAncestor(checkout, sha, base) || isCherryPicked(checkout, base, sha),
      )
    );
  };
  return [
    lookAt(
      'One card per branch',
      sharedBranchProblems(items),
      'no repo’s feature branch has more than one open card',
      {
        fix: 'Doctor never merges: run backlog drop ID --into CARD for the one to keep, or backlog drop ID for a stray',
      },
    ),
    lookAt(
      'One card per story',
      sharedStoryProblems(items),
      'no story is named by more than one open card',
    ),
    lookAt(
      'One card per PR',
      sharedPrProblems(items),
      'no repo’s PR is held by more than one open card',
    ),
    lookAt(
      'PR cards have a branch',
      prWithoutBranchProblems(items),
      'every open card that holds a PR records its branch',
    ),
    lookAt(
      'Landed cards',
      landedOpenProblems(items, tipsOf, inDefault),
      'no open card’s work is already in the default branch',
      { fix: 'Run backlog done ID for each: a deploy closes only what its range holds' },
    ),
    lookAt(
      'Closed cards’ runs',
      closedCardRunProblems(items, agents()),
      'no run is still going on a dropped or landed card',
    ),
  ];
};

/** A repo on a card or a cardless run is checked against the repos a store that takes no typed repo vouches for. */
export const repoCheck: Check = ({ home, items, agents, stories: facts }) => {
  const { stories, builds } = facts();
  const anchored = [
    ...builds.map((build) => build.repo),
    // a PR story's repo is the PR's; a local story's would come from running git, which a report does not
    ...stories.map((story) => (story.meta.kind === 'github' ? story.meta.repo : null)),
    ...seenCheckoutRepos(home),
  ].filter((repo): repo is string => !!repo);
  const cardUses: RepoUse[] = items().flatMap((item) =>
    item.repo
      ? [
          {
            repo: item.repo,
            kind: 'card' as const,
            label: `${item.id}${isDropped(item) ? ' (dropped)' : ''}`,
          },
        ]
      : [],
  );
  // a run with a card is the card's, and "Card runs" has its typed repo
  const runUses: RepoUse[] = agents()
    .flatMap((agent) => [...(agent.earlier ?? []), agent])
    .flatMap((run) =>
      run.repo && !run.card ? [{ repo: run.repo, kind: 'run' as const, label: run.name }] : [],
    );
  const repos = repoProblems(anchored, [...cardUses, ...runUses]);
  const found: Finding[] = [
    lookAt(
      'Repos',
      repos.suspects,
      'every repo on a card or a cardless run is known or looks like no known repo',
    ),
  ];
  if (repos.owners.length) {
    found.push({ level: 'INFO', name: 'Repo owners', detail: firstFive(repos.owners) });
  }
  if (repos.unvouched.length) {
    found.push({
      level: 'INFO',
      name: 'Unvouched repos',
      detail: `no checkout, build or story names ${firstFive(repos.unvouched)}`,
    });
  }
  return found;
};

/** A repo's worktrees folder sits next to its checkout: `<repo's parent>/<repo>-worktrees` (AGENTS.md, Git). */
export const worktreesFolderOf = (checkout: string): string => `${checkout}-worktrees`;

/**
 * A file in a worktrees folder that is not a `<branch>.notes.md`: the folders are each known checkout's `-worktrees` folder and the
 * `-worktrees` folders the cards' worktrees sit in (never a main checkout's parent). Dotfiles and folders (`notes-archive/`) are skipped.
 */
export function strayWorktreeFiles(
  worktrees: (string | null)[],
  checkouts: string[] = [],
): string[] {
  const folders = new Set([
    ...checkouts.map(worktreesFolderOf),
    ...worktrees.flatMap((tree) =>
      tree && isWorktreesFolder(path.dirname(tree)) ? [path.dirname(tree)] : [],
    ),
  ]);
  return [...folders].flatMap((folder) =>
    fileNamesIn(folder)
      .filter((name) => !name.startsWith('.') && !name.endsWith('.notes.md'))
      .map((name) => path.join(folder, name)),
  );
}

/** Only notes files live loose in the worktrees folder (AGENTS.md, Git): logs, codemods and scratch go in the agent's scratchpad. */
export const worktreeFilesCheck: Check = ({ home, items }) => [
  lookAt(
    'Worktrees folder',
    strayWorktreeFiles(
      items().map((item) => item.worktree),
      seenCheckouts(home),
    ),
    'only <branch>.notes.md files sit loose in the worktrees folder',
    {
      fix: 'Move each file to your scratchpad or delete it: AGENTS.md keeps scratch text out of the worktrees folder',
    },
  ),
];

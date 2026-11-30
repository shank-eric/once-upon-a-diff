import { backfillCards } from '../../../features/runs/service.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import {
  cardBranchProblems,
  cardRunProblems,
  duplicateCardProblems,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import { openRunWorktreeProblems } from '@once-upon-a-diff/state/queues/backlog/worktree-check';
import { seenCheckoutRepos } from '@once-upon-a-diff/foundation/repos';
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

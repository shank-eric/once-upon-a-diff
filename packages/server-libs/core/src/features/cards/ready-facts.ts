/**
 * The facts the Ready doors read for a card (state/src/queues/backlog/ready.ts), rebuilt from files and git so `once-upon card status` can
 * give the board's column without the bridge (ADR-15): GitHub's last answer for the card's branch and typed PR from
 * `<home>/github-answers.json` (what the board itself shows after a restart; a week old at most), and the commits of its branch on no remote
 * ref, counted in the checkout its latest work run started in. What is not there reads as unknown, which `readyColumn` treats as Ready, as the
 * board does before GitHub has answered. Not read: the moved-past-the-reviewed-commit fact (`working`), which needs patch ids.
 */
import {
  readGithubAnswers,
  type GithubAnswers,
} from '@once-upon-a-diff/adapters/stores/github-answers';
import { unpushedCount } from '@once-upon-a-diff/adapters/git';
import { isShipped } from '@once-upon-a-diff/terms/shipped';
import { branchKey, prKey } from '@once-upon-a-diff/terms/ids';
import {
  notLandedElsewhere,
  readyFactsOf,
  type ReadyFacts,
} from '@once-upon-a-diff/state/queues/backlog/ready';
import type { PrInfo } from '@once-upon-a-diff/contracts/types';
import { wasReset } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { isWorkRun } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';

/** The facts, with what they came from: the PR number GitHub gave and when it last answered (ms), and the unpushed count (null: not known). */
export interface FileReadyFacts {
  facts: ReadyFacts;
  prNumber: number | null;
  answeredAt: number | null;
  unpushed: number | null;
  /** GitHub's answer says the branch's PR merged: the board puts the card in Done by its merge paths, which status has no part in */
  merged: boolean;
}

/** The checkout the card's latest work run started in, if the ledger kept one. */
function checkoutOf(runs: LedgerAgent[]): string | null {
  const work = runs.filter((run) => isWorkRun(run) && run.cwd);
  return work.at(-1)?.cwd ?? null;
}

/** The latest work run's PR number first, else the card's own (a reset card's may be the landed one: never). */
export const typedPrOf = (
  item: Pick<BacklogItem, 'pr' | 'reset_at'>,
  runs: LedgerAgent[],
): number | null | undefined =>
  [...runs].reverse().find(isWorkRun)?.result?.pr ?? (wasReset(item) ? null : item.pr);

const unknownFacts = (): FileReadyFacts => ({
  facts: { pr: 'unknown', pushed: null },
  prNumber: null,
  answeredAt: null,
  unpushed: null,
  merged: false,
});

type BranchAnswer = GithubAnswers['branches'][string] | undefined;
type TypedPr = PrInfo | null;

function typedAnswer(
  answers: GithubAnswers,
  item: { repo: string; branch: string },
  typedPr: number | null | undefined,
): TypedPr {
  return typedPr
    ? notLandedElsewhere(answers.prs[prKey(item.repo, typedPr)]?.info, item.branch)
    : null;
}

const isShippedBy = (answer: BranchAnswer, typed: TypedPr): boolean =>
  isShipped({ pr: typed }) || isShipped({ pr: answer?.pr });

function factsOfAnswers(
  answer: BranchAnswer,
  typed: TypedPr,
  unpushed: number | null,
): FileReadyFacts {
  return {
    facts: readyFactsOf({ branchPr: answer?.pr, typedPr: typed, unpushed }),
    prNumber: answer?.pr?.number ?? typed?.number ?? null,
    answeredAt: answer?.at ?? null,
    unpushed,
    merged: isShippedBy(answer, typed),
  };
}

export function readyFactsFromFiles(
  home: string,
  item: Pick<BacklogItem, 'repo' | 'branch' | 'pr' | 'reset_at'>,
  runs: LedgerAgent[],
  now = Date.now(),
): FileReadyFacts {
  const { repo, branch } = item;
  if (!repo || !branch) {
    return unknownFacts();
  }
  const answers = readGithubAnswers(home, now);
  const answer = answers.branches[branchKey(repo, branch)];
  const typed = typedAnswer(answers, { repo, branch }, typedPrOf(item, runs));
  const dir = checkoutOf(runs);
  return factsOfAnswers(answer, typed, dir ? unpushedCount(dir, branch) : null);
}

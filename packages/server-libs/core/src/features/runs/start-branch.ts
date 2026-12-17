import { repoOfCheckout, typedRepoNote } from '@once-upon-a-diff/foundation/repos';
import { prHeadBranch } from '@once-upon-a-diff/foundation/gh';
import { needsBranch, text } from './start-context.ts';
import type { Stamp, Start } from './start-context.ts';
import type { RunIo } from './start-types.ts';

/** The PR's head branch, or null (with a warning) when gh cannot say; a storyteller with no card has nothing else to read, so it is refused. */
async function askPrHead(run: Start, repo: string | null, options: RunIo): Promise<string | null> {
  try {
    if (!repo) {
      throw new Error('no repo to ask about (--repo owner/name)');
    }
    const head = await (options.prHead ?? prHeadBranch)(repo, Number(run.typedPr));
    if (!head) {
      throw new Error('it has no head branch');
    }
    return head;
  } catch (err) {
    const why = `gh could not read #${run.typedPr}: ${(err as Error).message}`;
    if (run.role === 'storyteller' && !run.card) {
      throw new Error(`${why}; pass --branch NAME`);
    }
    run.warn(`once-upon: ${why}`);
    return null;
  }
}

const prRepoOf = (run: Start, item: { repo?: string | null } | null | undefined): string | null =>
  (run.card ? item?.repo : null) ?? text(run.input.repo) ?? repoOfCheckout(run.input.cwd);

/**
 * --pr and no --branch: the PR's head branch is the run's branch, and a card that has none gets it too, so the board joins
 * the run, the card, the PR and the story by one branch. gh being down is no reason to refuse a start, except for a
 * storyteller: with no branch it has nothing to read.
 */
export async function branchOfPr(
  run: Start,
  options: RunIo,
): Promise<{ branch: string | null; pr: string | null; stamp: Stamp | null }> {
  const { card } = run;
  const typed = { branch: run.typedBranch, pr: run.typedPr, stamp: null };
  if (!run.typedPr || run.typedBranch) {
    return typed;
  }
  const item = card ? run.lookup(card) : null;
  if (card && !needsBranch(item)) {
    return typed;
  }
  const repo = prRepoOf(run, item);
  const head = await askPrHead(run, repo, options);
  if (!head) {
    return typed;
  }
  // the registry cannot write the backlog: the run starts on the typed branch, and the card is stamped once the run is
  // accepted, so a refused start leaves the card as it was
  return card
    ? { branch: head, pr: null, stamp: { branch: head, repo } }
    : { ...typed, branch: head };
}

/** A typed --branch on an open card with no branch stamps the card too. */
export function stampOfBranch(run: Start): Stamp | null {
  const item = run.card ? run.lookup(run.card) : null;
  if (!run.typedBranch || !needsBranch(item)) {
    return null;
  }
  return {
    branch: run.typedBranch,
    repo: item.repo ?? text(run.input.repo) ?? repoOfCheckout(run.input.cwd),
  };
}

/**
 * A repo typed on a run that has no card (or whose card has no repo yet, so the typed one is kept) is checked; a run on a
 * card that has a repo takes the card's, and the registry already says so.
 */
export function warnTypedRepo(run: Start): void {
  const typedRepo = text(run.input.repo);
  const cardHasRepo = !!(run.card && run.lookup(run.card)?.repo);
  if (!typedRepo || cardHasRepo) {
    return;
  }
  const note = typedRepoNote(run.home, typedRepo, {
    cardRepos: run.store.listed().map((item) => item.repo),
    origin: repoOfCheckout(run.input.cwd),
  });
  if (note) {
    run.warn(`once-upon: ${note}`);
  }
}

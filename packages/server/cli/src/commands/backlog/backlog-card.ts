import { currentBranch, repoOfCheckout, sameRepo } from '@once-upon-a-diff/foundation/repos';
import { isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { moveBranch } from '@once-upon-a-diff/core/features/runs/service';
import { liveCardIds } from '@once-upon-a-diff/state/queues/backlog/implicit';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { out } from '../../output.ts';
import { cwdOf } from '../../run-context.ts';
import { cardRepoOf, warnTypedRepo } from '../../typed-repo.ts';
import type { CliOpts } from '../../types.ts';
import { text, type Call } from './call.ts';

/** `adopt`: a card an agent made becomes a backlog card, with its own id: its runs already name it. */
export function adopt({ opts, words, adoptStarted }: Call) {
  const adopted = adoptStarted(words[0], text(opts.title));
  return out(`${adopted.id} adopted: ${adopted.title}`);
}

/** The title is the words after `add`, or --title / --title-file / --title - (not both). */
function titleOf(opts: CliOpts, words: string[]): string {
  const flagged = text(opts.title);
  if (flagged !== null && words.length) {
    throw new Error('give the title as words or as --title, not both');
  }
  return flagged ?? words.join(' ');
}

/** The card an agent made that an `add` on this repo and branch would make: not listed yet, a run of it is open, and it is on the branch. */
function liveCardOn(call: Call, repo: string | null, branch: string | null) {
  if (!isFeatureBranch(branch)) {
    return undefined;
  }
  const live = liveCardIds(new AgentRegistry(call.home).agents(), Date.now());
  return call
    .implicit()
    .find(
      (card) =>
        live.has(card.id) &&
        card.branch === branch &&
        (repo ? sameRepo(card.repo, repo) : !card.repo),
    );
}

export function add(call: Call) {
  const { home, opts, words, store, who } = call;
  const title = titleOf(opts, words);
  warnTypedRepo(home, text(opts.repo), cwdOf());
  // the checkout the command runs in names the repo unless --repo says otherwise
  const repo = cardRepoOf(home, text(opts.repo), cwdOf()) ?? repoOfCheckout(cwdOf());
  const branch = text(opts.branch);
  // work and its card are one card: a card an agent made with a run open on this repo and branch is the card this add would make,
  // so it is adopted with this title and note (as `adopt` does) and no second card is written. A card whose runs are all over
  // is earlier work on a reused branch name: this one is its own
  const live = liveCardOn(call, repo, branch);
  if (live) {
    const joined = call.adoptStarted(live.id, title, text(opts.note));
    return out(
      `${joined.id} added: ${joined.title} (joined the implicit card for ${branch}, so its runs are on it)`,
    );
  }
  let item = store.add({ title, note: text(opts.note), repo, branch, by: who });
  if (opts.research) {
    item = store.research(item.id, true, who);
  }
  return out(`${item.id} added: ${item.title}`);
}

export function edit({ home, opts, store, who, found }: Call) {
  const item = found();
  // a flag left out stays; an empty --note, --repo or --story clears it (a flag with no value reads as true, so it is not text)
  const changes = {
    title: text(opts.title),
    note: text(opts.note),
    repo: text(opts.repo),
    story: text(opts.story),
  };
  if (Object.values(changes).every((value) => value === null)) {
    throw new Error('change something: --title, --note, --repo or --story');
  }
  warnTypedRepo(home, changes.repo, cwdOf());
  const edited = store.edit(
    item.id,
    {
      title: changes.title ?? undefined,
      note: changes.note ?? undefined,
      repo: cardRepoOf(home, changes.repo, cwdOf()) ?? undefined,
      story: changes.story ?? undefined,
    },
    who,
  );
  return out(`${edited.id} edited: ${edited.title}`);
}

/** The branch the work starts on: --branch, the card's own, or the branch the session is on unless it is a default branch. */
function startBranch(opts: CliOpts, item: BacklogItem): string | null {
  const typed = text(opts.branch) ?? item.branch;
  if (typed !== null) {
    return typed;
  }
  const current = currentBranch(cwdOf());
  return isFeatureBranch(current) ? current : null;
}

export function start({ home, opts, store, who, found }: Call) {
  const item = found();
  if (item.research) {
    throw new Error(
      `${item.id} is a research card (no code): once-upon backlog research ${item.id} --off before starting work on it`,
    );
  }
  // the branch the session is on, unless it is a default branch (then the work has no branch yet: say which)
  const branch = startBranch(opts, item);
  if (!branch) {
    throw new Error('this checkout is not on a work branch: pass --branch NAME');
  }
  warnTypedRepo(home, item.repo ? null : text(opts.repo), cwdOf());
  const started = store.start(item.id, {
    branch,
    repo: cardRepoOf(home, text(opts.repo), cwdOf()) ?? item.repo ?? repoOfCheckout(cwdOf()),
    by: who,
  });
  return out(`${started.id} started on ${started.branch}: ${started.title}`);
}

/** `branch ID NEW`: the author renamed or switched its branch. */
export function branch({ home, words, who, found }: Call) {
  // the card's branch is what the board reads, and each open run of the card keeps its own copy, so both move. The card is
  // written first, then the runs: after a crash, running it again finishes
  const item = found();
  const moved = moveBranch(home, item.id, words[1], who);
  if (moved.unchanged) {
    return out(`${moved.id} already on ${moved.to}`);
  }
  return out(
    `${moved.id} branch ${moved.from ?? 'none'} -> ${moved.to} (runs: ${moved.runsMoved})`,
  );
}

/**
 * `claim` is retired (ADR-29): a card's runs say who works it, so `dispatch` and `agent start --card` need no claim first. The
 * verb stays so an editor that still calls it keeps working: it writes nothing, and `--branch` starts the card, as it always did.
 * Remove it once no editor session still runs the old skill.
 */
export function claim({ home, opts, store, who, found }: Call) {
  const item = found();
  const branch = text(opts.branch);
  const typedRepo = text(opts.repo);
  if (typedRepo && item.repo && !sameRepo(typedRepo, item.repo)) {
    throw new Error(`${item.id} is on ${item.repo}, not ${typedRepo}: edit the card's repo first`);
  }
  const note = 'claim is retired: dispatch and agent start no longer need it';
  if (!branch) {
    return out(`${note}\n${item.id}: ${item.title}`);
  }
  // on a card with no repo, --repo is kept by the start
  warnTypedRepo(home, item.repo ? null : typedRepo, cwdOf());
  store.start(item.id, {
    branch,
    repo: cardRepoOf(home, typedRepo, cwdOf()) ?? item.repo ?? repoOfCheckout(cwdOf()),
    by: who ?? text(opts.agent) ?? 'cli',
  });
  return out(`${note}\n${item.id} started on ${branch}: ${item.title}`);
}

export function move({ opts, store, who, found }: Call) {
  const item = found();
  const before = text(opts.before);
  if (!before && !opts.top && !opts.bottom) {
    throw new Error('move it --before ID, --top or --bottom');
  }
  const edge = opts.top ? 'top' : 'bottom';
  store.move(item.id, before ? { before } : { edge }, who);
  return out(`${item.id} moved ${before ? `before ${before}` : `to the ${edge}`}: ${item.title}`);
}

export function done({ opts, words, store, who, found }: Call) {
  // by id: the work landed. A deploy marks cards by the commit each recorded (`land`), never by a branch name
  if (!words[0] || opts.branch) {
    throw new Error('mark an item done by ID: once-upon backlog done ID [--sha SHA]');
  }
  const item = found();
  // the card's link to its work is recorded before it lands, so its story is found with no branch match
  if (item.repo && item.branch && !item.attached) {
    store.attach(item.id, { repo: item.repo, branch: item.branch, by: who });
  }
  const landed = store.done(item.id, {
    sha: text(opts.sha),
    outcome: text(opts.outcome),
    by: who,
  });
  return out(
    `${landed.id} done${landed.landed_sha ? ` at ${landed.landed_sha}` : ''}: ${landed.title}`,
  );
}

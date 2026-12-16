/*
 * The backlog from the terminal: `once-upon backlog add|list|show|dump|edit|start|done|land|hold|unhold|skip-critic|someday|drop|reopen`. It reads and writes the backlog file
 * (state/src/queues/backlog/index.ts) in-process, so nothing goes over HTTP; the board shows the items as its Backlog column.
 */
import { formatTime, isFeatureBranch } from '@once-upon-a-diff/foundation/settings';
import { repoOfCheckout, currentBranch, sameRepo } from '@once-upon-a-diff/foundation/repos';

import { BacklogStore, cardLookup } from '@once-upon-a-diff/state/queues/backlog/index';
import { dropRunsProblem, runsOf } from '@once-upon-a-diff/state/queues/backlog/phase';
import { moveBranch } from '@once-upon-a-diff/core/features/runs/service';
import {
  landItems,
  recordedTips,
  shipBlockedBy,
} from '@once-upon-a-diff/state/queues/backlog/landing';
import { liveCardIds } from '@once-upon-a-diff/state/queues/backlog/implicit';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { out } from '../output.ts';
import { cardRepoOf, warnTypedRepo } from '../typed-repo.ts';
import { restoreArchivedCard } from '@once-upon-a-diff/state/queues/backlog/archive';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import {
  displayStateOf,
  isDropped,
  isListed,
  isOnHold,
  isClosed,
  isSomeday,
  shippedAt,
  standingOf,
} from '@once-upon-a-diff/state/queues/backlog/card-state';
import { cwdOf } from '../run-context.ts';

const USAGE =
  'usage: once-upon backlog add ("TITLE" | --title TEXT | --title-file PATH | --title -) [--note TEXT | --note-file PATH | --note -] [--repo owner/name] [--branch NAME] [--research] [--by NAME]\n' +
  '       once-upon backlog list [--all] [--json] [--someday] [--implicit]\n' +
  '       once-upon backlog dump [--json] [ID...]\n' +
  '       once-upon backlog adopt ID [--title TEXT] [--by NAME]\n' +
  '       once-upon backlog show ID\n' +
  '       once-upon backlog edit ID [--title TEXT] [--note TEXT | --note-file PATH | --note -] [--repo owner/name] [--story ID]\n' +
  '       once-upon backlog start ID [--branch NAME] [--repo owner/name] [--by NAME]\n' +
  '       once-upon backlog branch ID NEW-BRANCH [--by NAME]\n' +
  '       once-upon backlog move ID --before ID | --top | --bottom\n' +
  '       once-upon backlog done ID [--sha SHA] [--outcome TEXT | --outcome-file PATH] [--by NAME]\n' +
  '       once-upon backlog land [PICKED_SHA...] --from REF --to REF [--by NAME] [--dry-run]\n' +
  '       once-upon backlog ship-check SHA... --from REF\n' +
  '       once-upon backlog hold ID [--reason TEXT | --reason-file PATH] [--off]\n' +
  '       once-upon backlog unhold ID\n' +
  '       once-upon backlog skip-critic ID [--off]\n' +
  '       once-upon backlog research ID [--off]\n' +
  '       once-upon backlog after ID OTHER-ID | ID --off\n' +
  '       once-upon backlog someday ID [--off]\n' +
  '       once-upon backlog drop ID [--into CARD]\n' +
  '       once-upon backlog reopen ID';

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** the state the CLI reports: done once it landed (the store keeps started or open), unless it was dropped after */
const reported = (item: BacklogItem): string => {
  if (item.implicit) {
    return 'implicit';
  }
  return displayStateOf(item);
};

/** the reported state (marked when the card is on hold or someday) */
const stateOf = (item: BacklogItem): string => {
  const state = reported(item);
  const marks = [isOnHold(item) && 'on hold', isSomeday(item) && 'someday'].filter(Boolean);
  return marks.length ? `${state} (${marks.join(', ')})` : state;
};

/** an item as `show` and `list --json` print it, with its reported state */
const shown = (item: BacklogItem) => ({ ...item, state: reported(item) });

function describe(item: BacklogItem, home: string): string {
  const where = [item.repo, item.branch].filter(Boolean).join(' ');
  return [item.id, stateOf(item), where || '-', item.title, formatTime(item.added_at, home)].join(
    '\t',
  );
}

/** One call of `backlog VERB`: the store, the words after the verb and the lookups the verbs share. */
interface Call {
  home: string;
  opts: CliOpts;
  /** the words after the verb: an id, a title */
  words: string[];
  store: BacklogStore;
  who: string | null;
  /** the stored card the first word names (an agent's card included, no adopt first) */
  found(): BacklogItem;
  /** the cards agents made (ADR-29): stored, but not listed in the backlog until adopted */
  implicit(): BacklogItem[];
  adoptCard(id: string | undefined, title: string | null, note?: string | null): AdoptedCard;
  adoptStarted(id: string | undefined, title: string | null, note?: string | null): BacklogItem;
}

type AdoptedCard = {
  card: BacklogItem;
  adopted: BacklogItem;
};

type Verb = (call: Call) => unknown;

function callOf(home: string, opts: CliOpts, words: string[]): Call {
  const store = new BacklogStore(home);
  const who = text(opts.by);
  const implicit = () =>
    store
      .items()
      .filter((one) => one.source === 'agent' && !isListed(one) && !isDropped(one))
      .map((one) => ({ ...one, implicit: true as const }));
  // any stored card by its id (ADR-29): a card an agent made needs no adopt first
  const found = () => {
    const item = store.items().find((one) => one.id === words[0]);
    if (!item) {
      throw new Error(`no backlog item ${words[0] || ''}`.trim());
    }
    return item;
  };
  // a card an agent made, listed in the backlog under its own id, as `adopt` and `drop` need it
  const adoptCard = (id: string | undefined, title: string | null, note?: string | null) => {
    if (store.listed().some((one) => one.id === id)) {
      throw new Error(`${id} is already a card`);
    }
    const card = implicit().find((one) => one.id === id);
    if (!card) {
      throw new Error(
        `no such card ${id ?? ''}: only a card an agent made (backlog list --implicit) can be adopted`.trim(),
      );
    }
    const adopted = store.adopt(card.id, { title, note, by: who ?? card.added_by });
    return { card, adopted };
  };
  // a card with a branch is started on it, so it reads as work done or under way: no Assign while its author runs, and a built
  // card on a branch reaches Ready instead of leaving the board. Start needs a branch, so a card with none stays open in the
  // Backlog (its runs still decide its column)
  const adoptStarted = (id: string | undefined, title: string | null, note?: string | null) => {
    const { card, adopted } = adoptCard(id, title, note);
    if (card.branch) {
      const first = runsOf(card, new AgentRegistry(home).agents())[0];
      const adder = who ?? first?.name ?? card.added_by;
      store.start(adopted.id, { branch: card.branch, repo: card.repo, by: adder });
    }
    return adopted;
  };
  return { home, opts, words, store, who, found, implicit, adoptCard, adoptStarted };
}

/** `adopt`: a card an agent made becomes a backlog card, with its own id: its runs already name it. */
function adopt({ opts, words, adoptStarted }: Call) {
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

function add(call: Call) {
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

const numbered = (items: BacklogItem[], home: string): string[] =>
  items.map((item, index) => `${index + 1}\t${describe(item, home)}`);

/** `list --implicit`: only the implicit cards, the live ones (a run open), or every one with --all. */
function listImplicit({ home, opts, implicit }: Call) {
  const live = liveCardIds(new AgentRegistry(home).agents(), Date.now());
  const cards = implicit().filter((item) => opts.all || live.has(item.id));
  if (opts.json) {
    return out(JSON.stringify(cards, null, 2));
  }
  return out(cards.length ? numbered(cards, home).join('\n') : 'No implicit cards.');
}

/** The cards `list` prints: the main list, the Someday section only with --someday, everything with --all (someday cards marked in place). */
function listedItems(opts: CliOpts, all: BacklogItem[], later: BacklogItem[]): BacklogItem[] {
  if (opts.someday) {
    return later;
  }
  return opts.all ? all : all.filter((item) => !isSomeday(item));
}

function list(call: Call) {
  const { home, opts, store, implicit } = call;
  if (opts.implicit) {
    return listImplicit(call);
  }
  const all = store.listed().filter((item) => opts.all || reported(item) === 'open');
  // the Someday section is collapsed: out of the main list, and printed (expanded) only by --someday
  const later = all.filter(isSomeday);
  const items = listedItems(opts, all, later);
  // --all is every card, the implicit ones too (marked)
  const shownItems = opts.all && !opts.someday ? [...items, ...implicit()] : items;
  if (opts.json) {
    return out(JSON.stringify(shownItems.map(shown), null, 2));
  }
  // in the board's order, numbered
  const lines = numbered(shownItems, home);
  if (opts.someday) {
    return out(
      later.length ? [`Someday (${later.length})`, ...lines].join('\n') : 'Nothing is someday.',
    );
  }
  if (later.length && !opts.all) {
    lines.push(`Someday (${later.length})`);
  }
  return out(items.length || later.length ? lines.join('\n') : 'No backlog items.');
}

/** A card as `dump` prints it: every stored field, then what card-state derives from them (the fold's answers, not the log's). */
function folded(item: BacklogItem) {
  const shipped = shippedAt(item, undefined, NaN);
  return {
    ...item,
    standing: standingOf(item),
    display_state: displayStateOf(item),
    listed: isListed(item),
    closed: isClosed(item),
    shipped_at: shipped === null ? null : new Date(shipped).toISOString(),
  };
}

/** `dump [--json] [ID...]`: every card the log folds to (the ones agents made too), or only those named. */
function dump({ opts, words, store }: Call) {
  const all = store.items();
  const cards = words.length ? words.map((id) => all.find((one) => one.id === id)) : all;
  const missing = words.filter((_, index) => !cards[index]);
  if (missing.length) {
    throw new Error(`no card ${missing.join(', ')}`);
  }
  const rows = cards.filter((one): one is BacklogItem => !!one).map(folded);
  if (opts.json) {
    return out(JSON.stringify(rows, null, 2));
  }
  return out(
    rows
      .map((row) =>
        [
          row.id,
          row.standing,
          row.display_state,
          row.listed ? 'listed' : 'unlisted',
          row.shipped_at ?? '-',
          row.title,
        ].join('\t'),
      )
      .join('\n') || 'No cards.',
  );
}

function show({ words, implicit, found }: Call) {
  const card = implicit().find((one) => one.id === words[0]);
  return out(JSON.stringify(shown(card ?? found()), null, 2));
}

function edit({ home, opts, store, who, found }: Call) {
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

function start({ home, opts, store, who, found }: Call) {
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
function branch({ home, words, who, found }: Call) {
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
function claim({ home, opts, store, who, found }: Call) {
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

function move({ opts, store, who, found }: Call) {
  const item = found();
  const before = text(opts.before);
  if (!before && !opts.top && !opts.bottom) {
    throw new Error('move it --before ID, --top or --bottom');
  }
  const edge = opts.top ? 'top' : 'bottom';
  store.move(item.id, before ? { before } : { edge }, who);
  return out(`${item.id} moved ${before ? `before ${before}` : `to the ${edge}`}: ${item.title}`);
}

function done({ opts, words, store, who, found }: Call) {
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

/** `land`: what deploy-local.sh runs after a deploy: --from the live commit before it, --to the deployed tip, and a batch deploy's picked shas as words. The checkout is the one the command runs in. */
function land({ home, opts, words, store, who }: Call) {
  const from = text(opts.from);
  const upto = text(opts.to);
  if (!from || !upto) {
    throw new Error('which deploy? pass --from REF --to REF (the range that went live)');
  }
  const repo = cwdOf();
  const registry = new AgentRegistry(home);
  const found = landItems({
    repo,
    repoName: repoOfCheckout(repo),
    items: store.items(),
    tips: recordedTips(registry.events()),
    range: { from, to: upto, picked: words },
    agents: registry.agents(),
  });
  for (const { item, sha } of found.landed) {
    if (opts['dry-run']) {
      out(`${item.id} would be done at ${sha}: ${item.title}`);
    } else {
      const landed = store.done(item.id, { sha, by: who ?? 'land' });
      out(`${landed.id} done at ${landed.landed_sha}: ${landed.title}`);
    }
  }
  for (const { item, why } of found.open) {
    out(
      `${item.id} still open, ${why}. If it landed: once-upon backlog done ${item.id} --sha SHA: ${item.title}`,
    );
  }
}

/**
 * `ship-check`: what deploy-local.sh asks before its gates: SHA... in the order they would ship on top of --from. It refuses (an error, one line
 * per commit) a commit whose card waits (`backlog after`) for a base that has not landed and is not an earlier commit of the batch. A
 * commit no card matches is allowed.
 */
function shipCheck({ home, opts, words, store }: Call) {
  const from = text(opts.from);
  if (!from || !words.length) {
    throw new Error(
      'which batch? once-upon backlog ship-check SHA... --from REF (the commits in shipping order)',
    );
  }
  const repo = cwdOf();
  const blocked = shipBlockedBy({
    repo,
    repoName: repoOfCheckout(repo),
    items: store.items(),
    tips: recordedTips(new AgentRegistry(home).events()),
    agents: [],
    shas: words,
    base: from,
  });
  if (blocked.length) {
    throw new Error(
      blocked
        .map(
          ({ sha, card, base }) =>
            `${sha} (${card.id} ${card.title}) ships after ${base.id} "${base.title}": ship it first, or put its commit before this one in the batch`,
        )
        .join('\n'),
    );
  }
  return out(`ship-check: ${words.length} commit(s) may ship`);
}

function hold({ opts, store, who, found }: Call) {
  const held = store.hold(found().id, !opts.off, who, text(opts.reason));
  return out(
    isOnHold(held)
      ? `${held.id} on hold: paused, out of the way in the On hold column, its work still counts (backlog hold ${held.id} --off, or backlog unhold ${held.id}, releases it)`
      : `${held.id} released: back where its runs put it`,
  );
}

function unhold(call: Call) {
  return hold({ ...call, opts: { ...call.opts, off: true } });
}

function skipCritic({ opts, store, who, found }: Call) {
  const skipped = store.skipCritic(found().id, !opts.off, who);
  return out(
    skipped.critic_skipped
      ? `${skipped.id} critic skipped: once its work is built it reads Ready, with no critic needed`
      : `${skipped.id} critic needed again: once its work is built it waits for a passing critic or a skip`,
  );
}

function research({ opts, store, who, found }: Call) {
  const marked = store.research(found().id, !opts.off, who);
  return out(
    marked.research
      ? `${marked.id} is a research card: its research run's done hand-back lands it (no critic, story or deploy), and the outcome stays on it`
      : `${marked.id} is a code card again: a research run's hand-back no longer lands it`,
  );
}

function after({ opts, store, who, found, words }: Call) {
  const item = found();
  if (opts.off) {
    store.after(item.id, null, who);
    return out(`${item.id} no longer waits for another card`);
  }
  const other = words[1];
  if (!other) {
    throw new Error(
      'after takes the id of the card to wait for (or --off): backlog after ID OTHER-ID',
    );
  }
  const waiting = store.after(item.id, other, who);
  return out(
    `${waiting.id} waits for ${waiting.waits_for}: it shows Agent checks or On hold, never Waiting, until that card is approved (then it is free to review and approve, and ships after that card lands) or is dropped (a reopened card re-arms it)`,
  );
}

function someday({ home, opts, store, who, found }: Call) {
  const item = found();
  // the ledger says whether the card's run is open (an agent working it)
  const maybe = store.someday(item.id, !opts.off, who, new AgentRegistry(home).agents());
  return out(
    isSomeday(maybe)
      ? `${maybe.id} someday: out of the main list, in the Someday section (backlog someday ${maybe.id} --off brings it back)`
      : `${maybe.id} back in the backlog, in its old place`,
  );
}

/** Why a card cannot be dropped into `into`, or null: its runs stay on their own repo's cards, and a closed card takes none. */
function dropIntoProblem(
  item: BacklogItem,
  into: string,
  stored: ReturnType<ReturnType<typeof cardLookup>>,
  target: { repo: string | null } | null,
): string | null {
  if (into === item.id) {
    return `${item.id} cannot be dropped into itself`;
  }
  if (isDropped(item)) {
    return `${item.id} is already dropped`;
  }
  if (!target) {
    return `no card ${into}: drop ${item.id} into a backlog card or an implicit card`;
  }
  if (stored?.closed) {
    return `${into} is ${stored.closed}: it takes no runs, so drop ${item.id} into another card`;
  }
  if (item.repo && target.repo && !sameRepo(item.repo, target.repo)) {
    return `${item.id} is on ${item.repo} and ${into} on ${target.repo}: runs stay on their own repo's cards`;
  }
  return null;
}

function drop(call: Call) {
  const { opts, words, store, who, implicit, found } = call;
  // an implicit card that was never adopted is only its runs: a drop with no --into takes it (adopted first, then dropped).
  // A card with an open run is refused: it would be left on no card
  if (words[0]) {
    restoreArchivedCard(call.home, words[0]);
  }
  const registry = new AgentRegistry(call.home);
  const agents = registry.agents();
  const fresh = implicit().find((one) => one.id === words[0]);
  // a card the keeper stored for a story is only its work, like an implicit one: it drops without being adopted
  const storyCard = store
    .items()
    .find((one) => one.id === words[0] && one.source === 'story' && !isListed(one));
  const item = fresh ?? storyCard ?? found();
  const into = text(opts.into);
  if (!into) {
    const problem = dropRunsProblem(item, agents);
    if (problem) {
      throw new Error(problem);
    }
    const dropped = fresh ? call.adoptCard(item.id, null).adopted : item;
    store.drop(dropped.id, who);
    return out(`${dropped.id} dropped: ${dropped.title}`);
  }
  // --into: its runs move to another card first, then the card goes. The runs are moved one event each, so a failure
  // part-way leaves the card undropped and running it again moves what is left
  const stored = cardLookup(store)(into);
  const problem = dropIntoProblem(
    item,
    into,
    stored,
    stored ?? implicit().find((one) => one.id === into) ?? null,
  );
  if (problem) {
    throw new Error(problem);
  }
  const runs = runsOf(item, agents);
  for (const run of runs) {
    registry.setCard(run, into, { by: who ?? undefined });
  }
  if (!fresh) {
    store.drop(item.id, who);
  }
  return out(
    `${item.id} dropped: ${item.title} (moved ${runs.length} run${runs.length === 1 ? '' : 's'} onto ${into})`,
  );
}

function reopen({ home, store, who, words, found }: Call) {
  // a card `once-upon compact` archived comes back into backlog.jsonl first
  if (words[0]) {
    restoreArchivedCard(home, words[0]);
  }
  const item = found();
  store.reopen(item.id, who);
  return out(`${item.id} reopened: ${item.title}`);
}

/** `backlog VERB`: one function per verb. */
const VERBS: Record<string, Verb> = {
  adopt,
  add,
  list,
  show,
  dump,
  edit,
  start,
  branch,
  claim,
  move,
  done,
  land,
  'ship-check': shipCheck,
  hold,
  unhold,
  'skip-critic': skipCritic,
  research,
  after,
  someday,
  drop,
  reopen,
};

function backlog(home: string, _cfg: Config, opts: CliOpts) {
  const [verb = '', ...words] = opts._ || [];
  if (!Object.hasOwn(VERBS, verb)) {
    throw new Error(USAGE);
  }
  return VERBS[verb](callOf(home, opts, words));
}

export const backlogCommands: Command[] = [
  {
    name: 'backlog',
    subs: [
      'add',
      'list',
      'show',
      'dump',
      'edit',
      'start',
      'claim',
      'branch',
      'adopt',
      'move',
      'done',
      'land',
      'ship-check',
      'hold',
      'unhold',
      'skip-critic',
      'research',
      'after',
      'someday',
      'drop',
      'reopen',
    ],
    usage: [
      '  once-upon backlog add "TITLE" [--note TEXT] [--repo owner/name] [--branch NAME]  keep something for later: a card in the board\'s Backlog column',
      '  once-upon backlog edit ID [--title TEXT] [--note TEXT] [--repo owner/name] [--story ID]  change an open card in place (an empty --note, --repo or --story clears it; a long note: --note-file PATH or --note -; --story links its story, for a repair)',
      '  once-upon backlog list [--all] [--json] [--someday] | show ID | drop ID [--into CARD] | reopen ID  the items in board order (open ones, or all), one item, drop one (an implicit card too; a card with an open run needs --into CARD, which moves it first), or bring a dropped one back',
      '  once-upon backlog dump [--json] [ID...]                                          every card as the fold computes it (standing, listed, closed, shipped time), those of agents too; or just those named',
      '  once-upon backlog done ID [--sha SHA] [--outcome TEXT]                           the work landed: the card goes to Done for an hour (--outcome keeps what it came to on the card)',
      '  once-upon backlog land [PICKED_SHA...] --from REF --to REF [--dry-run]           a deploy: mark done the cards whose recorded commit (agent finish --commit) is in the range (a repo with no deploy lands by merged PR: the bridge does it)',
      '  once-upon backlog ship-check SHA... --from REF                                   before a deploy: refuse a commit whose card waits (backlog after) for a base that has not landed and is not an earlier commit of the batch',
      '  once-upon backlog adopt ID [--title TEXT]                                        an implicit card (a run that did not start in the backlog; list --implicit shows them) becomes a backlog card with the same id',
      '  once-upon backlog hold ID [--reason TEXT] [--off] | unhold ID                    put the card on hold: paused, moved to the On hold column, its work still counts; no author starts on it until it is released',
      '  once-upon backlog skip-critic ID [--off]                                         the card needs no critic: built with none passing it is Ready for your review, not Agent checks',
      '  once-upon backlog research ID [--off] | add "TITLE" --research                  a research card (no code): its research run\'s done hand-back lands it, with no critic, story or deploy; the outcome stays on the card (dispatch --role research marks it itself)',
      '  once-upon backlog after ID OTHER-ID | ID --off                                   the card waits for another card: Agent checks or On hold, labeled "waits for <title>", never Waiting; free to review once that card is approved, ships after it lands; clears itself when that card lands or is dropped',
      '  once-upon backlog someday ID [--off]                                             maybe someday: out of the main list into a collapsed Someday section (list --someday shows it)',
      '  once-upon backlog move ID --before ID | --top | --bottom                        reorder: new items go to the bottom',
      "  once-upon backlog start ID [--branch NAME]                                       work began: the card moves onto that branch's work card",
      '  once-upon backlog branch ID NEW-BRANCH                                           the branch was renamed or switched: the card and its open runs move to it, so the board keeps its worktree and story',
      "  once-upon backlog claim ID [--branch NAME]                                       retired: writes nothing (a card's runs say who works it); --branch still starts the card",
    ],
    run: backlog,
  },
];

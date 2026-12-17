import { repoOfCheckout } from '@once-upon-a-diff/foundation/repos';
import {
  landItems,
  recordedTips,
  shipBlockedBy,
} from '@once-upon-a-diff/state/queues/backlog/landing/index';
import { isOnHold, isSomeday } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { out } from '../output.ts';
import { cwdOf } from '../run-context.ts';
import { text, type Call } from './backlog-call.ts';

/** `land`: what deploy-local.sh runs after a deploy: --from the live commit before it, --to the deployed tip, and a batch deploy's picked shas as words. The checkout is the one the command runs in. */
export function land({ home, opts, words, store, who }: Call) {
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
export function shipCheck({ home, opts, words, store }: Call) {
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

export function hold({ opts, store, who, found }: Call) {
  const held = store.hold(found().id, !opts.off, who, text(opts.reason));
  return out(
    isOnHold(held)
      ? `${held.id} on hold: paused, out of the way in the On hold column, its work still counts (backlog hold ${held.id} --off, or backlog unhold ${held.id}, releases it)`
      : `${held.id} released: back where its runs put it`,
  );
}

export function unhold(call: Call) {
  return hold({ ...call, opts: { ...call.opts, off: true } });
}

export function skipCritic({ opts, store, who, found }: Call) {
  const skipped = store.skipCritic(found().id, !opts.off, who);
  return out(
    skipped.critic_skipped
      ? `${skipped.id} critic skipped: once its work is built it reads Ready, with no critic needed`
      : `${skipped.id} critic needed again: once its work is built it waits for a passing critic or a skip`,
  );
}

export function research({ opts, store, who, found }: Call) {
  const marked = store.research(found().id, !opts.off, who);
  return out(
    marked.research
      ? `${marked.id} is a research card: its research run's done hand-back lands it (no critic, story or deploy), and the outcome stays on it`
      : `${marked.id} is a code card again: a research run's hand-back no longer lands it`,
  );
}

export function after({ opts, store, who, found, words }: Call) {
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

export function someday({ home, opts, store, who, found }: Call) {
  const item = found();
  // the ledger says whether the card's run is open (an agent working it)
  const maybe = store.someday(item.id, !opts.off, who, new AgentRegistry(home).agents());
  return out(
    isSomeday(maybe)
      ? `${maybe.id} someday: out of the main list, in the Someday section (backlog someday ${maybe.id} --off brings it back)`
      : `${maybe.id} back in the backlog, in its old place`,
  );
}

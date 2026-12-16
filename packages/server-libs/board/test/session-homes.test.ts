import '@once-upon-a-diff/test-kit/env';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp, writeJson } from '@once-upon-a-diff/test-kit/files';
import { implicitCards } from '@once-upon-a-diff/state/records/agents/implicit';
import { registerRuns } from '@once-upon-a-diff/state/test/helpers';
import {
  NOW,
  checkoutOf,
  fullId,
  localStory,
  liveChild,
  prStory,
  registry,
} from '@once-upon-a-diff/state/test/board-fixtures';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';
import type { LearnedCards } from '@once-upon-a-diff/core/features/cards/learned';
import { sessionsOnceProblems } from '@once-upon-a-diff/state/queues/backlog/board-invariants';
import {
  sessionChangesNothingProblems,
  type ComparedCard,
} from '@once-upon-a-diff/state/queues/backlog/session-changes';
import { Board, noPrWatcher } from '../src/index.ts';
import { fakeWatcher, prInfo, sourceSaying } from './board-fixtures.ts';
import { sessionHomes } from '../src/stages/self-runs.ts';

const NOW_MS = NOW.getTime();
const ago = (minutes: number) => new Date(NOW_MS - minutes * 60000);

const run = (
  sid: string,
  name: string,
  state: LedgerAgent['state'],
  over: Partial<LedgerAgent> = {},
): LedgerAgent => ({
  sid,
  name,
  state,
  model: null,
  modelName: null,
  task: 't',
  started: ago(120),
  ended: state === 'done' ? ago(10) : null,
  outcome: null,
  kind: 'author',
  repo: 'acme/widgets',
  branch: 'feat/k12',
  card: 'ic_card00000001',
  lastEvent: ago(10),
  ...over,
});

const item = (over: Partial<BacklogItem>): BacklogItem =>
  ({
    id: 'bl_item0000001',
    repo: 'acme/widgets',
    branch: 'feat/item',
    state: 'started',
    landed_at: null,
    ...over,
  }) as BacklogItem;

/** The stored cards `card backfill` makes for the `ic_` cards the runs name: an `agent` card with the repo and branch its runs gave. */
const storedFor = (agents: LedgerAgent[]): BacklogItem[] =>
  implicitCards(agents).map(
    (card) =>
      ({
        id: card.id,
        repo: card.repo,
        branch: card.branch,
        state: 'open',
        source: 'agent',
        landed_at: null,
      }) as BacklogItem,
  );
const homes = (agents: LedgerAgent[], items: BacklogItem[] = []) =>
  sessionHomes(agents, [...items, ...storedFor(agents)]);

test('a session’s open runs on one card place it there, a parked one included', () => {
  for (const state of ['running', 'plan', 'fixing', 'waiting'] as const) {
    const found = homes([run('aaaaaaa1', 'ou-one', state, { ended: null })]).get('aaaaaaa1');
    assert.deepEqual(found, {
      card: 'ic_card00000001',
      repo: 'acme/widgets',
      branch: 'feat/k12',
      open: true,
    });
  }
});

test('only a run places a session: a card whose session field names it, with no run, gives it no home', () => {
  const agents = [
    run('aaaaaaa1', 'ou-open', 'running', { ended: null, card: 'ic_card00000001' }),
    run('aaaaaaa2', 'ou-done', 'done', { card: 'ic_card00000002', branch: 'feat/two' }),
  ];
  const byField = [
    item({ id: 'bl_field000001', session: 'aaaaaaa3', branch: 'feat/three' }),
    item({ id: 'bl_field000002', session: 'aaaaaaa1', branch: 'feat/four' }),
  ];
  const found = homes(agents, byField);
  assert.deepEqual([...found.keys()].sort(), ['aaaaaaa1', 'aaaaaaa2']);
  for (const [sid, home] of found) {
    const named = agents.filter((one) => one.sid === sid && one.card === home.card);
    assert.ok(named.length, `${sid} is placed on ${home.card}, which none of its runs name`);
    assert.equal(
      home.open,
      named.some((one) => !one.ended),
    );
  }
});

test('a session whose open runs name two cards, or whose only run names none, has no home', () => {
  const two = [
    run('aaaaaaa1', 'ou-one', 'running', { ended: null }),
    run('aaaaaaa1', 'ou-two', 'running', { ended: null, card: 'ic_card00000002' }),
  ];
  assert.equal(homes(two).size, 0);
  assert.equal(homes([run('aaaaaaa1', 'ou-one', 'running', { card: null })]).size, 0);
});

test('with no run open, the latest carded run counts however long ago it ended, and is a finished claim', () => {
  const finished = (minutes: number) =>
    run('aaaaaaa1', 'ou-one', 'done', { ended: ago(minutes), lastEvent: ago(minutes) });
  for (const minutes of [29, 30, 31, 180, 60 * 24 * 3]) {
    const found = homes([finished(minutes)]).get('aaaaaaa1');
    assert.equal(found?.card, 'ic_card00000001', `${minutes} minutes`);
    assert.equal(found?.open, false, 'no open run placed it');
  }
});

test('the latest STARTED carded run places a session, whatever ran last; a tie takes the later one', () => {
  const agents = [
    run('aaaaaaa1', 'ou-first', 'done', {
      started: ago(120),
      ended: ago(100),
      lastEvent: ago(1),
      card: 'ic_card00000001',
    }),
    run('aaaaaaa1', 'ou-second', 'done', {
      started: ago(60),
      ended: ago(55),
      lastEvent: ago(50),
      card: 'ic_card00000002',
      branch: 'feat/b',
    }),
  ];
  assert.equal(homes(agents).get('aaaaaaa1')?.branch, 'feat/b', 'started later, active earlier');
  const tie = agents.map((one) => ({ ...one, started: ago(60) }));
  assert.equal(homes(tie).get('aaaaaaa1')?.branch, 'feat/b', 'the later one in the ledger');
  const restarted = run('aaaaaaa1', 'ou-first', 'done', {
    started: ago(10),
    ended: ago(5),
    lastEvent: ago(5),
    earlier: [agents[0]],
  });
  assert.equal(
    homes([restarted, agents[1]]).get('aaaaaaa1')?.branch,
    'feat/k12',
    'a restart counts by its new start',
  );
});

test('open runs win over a newer finished run on another card, and only the latest card counts when none is open', () => {
  const agents = [
    run('aaaaaaa1', 'ou-open', 'running', {
      ended: null,
      card: 'ic_card00000002',
      branch: 'feat/b',
      lastEvent: ago(20),
    }),
    run('aaaaaaa1', 'ou-newer', 'done', { lastEvent: ago(1), ended: ago(1) }),
  ];
  assert.equal(homes(agents).get('aaaaaaa1')?.branch, 'feat/b');
  const none = [
    run('bbbbbbb2', 'ou-old', 'done', {
      card: 'ic_card00000002',
      branch: 'feat/b',
      ended: ago(20),
      lastEvent: ago(20),
    }),
    run('bbbbbbb2', 'ou-new', 'done', { ended: ago(5), lastEvent: ago(5) }),
  ];
  assert.equal(homes(none).get('bbbbbbb2')?.branch, 'feat/k12');
});

test('a dropped or landed item, and a card with no branch, give no home; a stored item answers with its own repo and branch', () => {
  const agents = [run('aaaaaaa1', 'ou-one', 'running', { ended: null, card: 'bl_item0000001' })];
  assert.deepEqual(homes(agents, [item({})]).get('aaaaaaa1'), {
    card: 'bl_item0000001',
    repo: 'acme/widgets',
    branch: 'feat/item',
    open: true,
  });
  assert.equal(homes(agents, [item({ state: 'dropped' })]).size, 0);
  assert.equal(homes(agents, [item({ landed_at: '2026-10-26T18:00:00Z' })]).size, 0);
  assert.equal(homes(agents, [item({ branch: null })]).size, 0);
  const branchless = [run('aaaaaaa1', 'ou-one', 'running', { ended: null, branch: null })];
  assert.equal(homes(branchless).size, 0);
});

/** What each session's own status says: the first as `says` (busy by default), the second only when `alsoSays` names it. */
function sayings(
  opts: {
    says?: 'working' | 'waiting' | 'idle';
    alsoSays?: 'working' | 'waiting' | 'idle';
    detail?: string;
  },
  sid: string,
  alsoSid: string | null,
) {
  const found = { [sid]: { status: opts.says ?? 'working', detail: opts.detail ?? null } };
  return alsoSid && opts.alsoSays
    ? { ...found, [alsoSid]: { status: opts.alsoSays, detail: null } }
    : found;
}

/** One busy session in `cwd` (a checkout on `develop`) and what `prep` registers or stores for it. */
interface WorldOptions {
  prep: (home: string, sid: string, sessions: string) => void;
  cwd?: string;
  /** a second busy session, in this checkout */
  also?: string;
  /** what the session's own status says: busy by default */
  says?: 'working' | 'waiting' | 'idle';
  /** what the second session's own status says */
  alsoSays?: 'working' | 'waiting' | 'idle';
  /** what GitHub says (default: nothing) */
  watcher?: ConstructorParameters<typeof Board>[2];
  /** the builds' lessons for the card keeper, collected here when given */
  learned?: LearnedCards[];
  /** the line the first session's status source gives (none by default) */
  detail?: string;
  /** build the board once more with the first session removed, as `without` */
  compare?: boolean;
}

async function world(opts: WorldOptions) {
  const home = tmp('homes-home');
  const sessions = tmp('homes-sessions');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  const child = liveChild();
  const sid = String(child.pid).padStart(8, '0');
  registry(
    sessions,
    child.pid,
    { cwd: opts.cwd ?? checkoutOf('widgets', 'develop'), name: 'main-checkout', status: 'busy' },
    child.procStart,
  );
  const second = opts.also ? liveChild() : null;
  if (second) {
    registry(
      sessions,
      second.pid,
      { cwd: opts.also, name: 'item-checkout', status: 'busy' },
      second.procStart,
    );
  }
  opts.prep(home, sid, sessions);
  const alsoSid = second ? String(second.pid).padStart(8, '0') : null;
  const board = new Board(
    home,
    new StoryStore({ home }),
    opts.watcher ?? noPrWatcher,
    new Builds(home),
    {
      source: sourceSaying(sayings(opts, sid, alsoSid)),
      now: () => NOW,
      ...(opts.learned
        ? { keeper: { apply: (one: LearnedCards) => opts.learned?.push(one) } }
        : {}),
    },
  );
  const data = await board.snapshot();
  const cards = data.lanes.flatMap((lane) => lane.cards);
  let without: BoardCard[] = [];
  if (opts.compare) {
    unlinkSync(path.join(sessions, `${child.pid}.json`));
    without = (await board.rebuild()).lanes.flatMap((lane) => lane.cards);
  }
  child.stop();
  second?.stop();
  return {
    cards,
    without,
    card: cards.find((card) => card.sessions.some((one) => one.id === fullId(child.pid))),
    id: fullId(child.pid),
    alsoId: second ? fullId(second.pid) : null,
    sid,
  };
}

const startedAgo = (minutes: number) => new Date(NOW_MS - minutes * 60000);

test('a session on develop with a fixer and a critic open on a card whose branch has a story joins that work card', async () => {
  const { card, cards, id } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(
        home,
        {
          sid,
          name: 'fix-k12',
          kind: 'author',
          card: 'ic_k12card000001',
          repo: 'acme/widgets',
          branch: 'feat/k12',
          started: startedAgo(5),
        },
        {
          sid,
          name: 'review-k12',
          kind: 'critic',
          card: 'ic_k12card000001',
          repo: 'acme/widgets',
          branch: 'feat/k12',
          started: startedAgo(4),
        },
      );
    },
  });
  assert.equal(card?.kind, 'work');
  assert.equal(card?.story?.id, 'acme-widgets-7');
  assert.ok(card?.sessions.some((one) => one.id === id));
  assert.equal(cards.filter((one) => one.kind === 'session').length, 0, 'no card of its own');
});

test('all its runs finished a few minutes ago (the 11/19 shape) still joins, and so does a session whose runs ended long ago', async () => {
  const finished = (minutes: number) => (home: string, sid: string) => {
    prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
    registerRuns(home, {
      sid,
      name: 'story-k12',
      kind: 'storyteller',
      card: 'ic_k12card000001',
      repo: 'acme/widgets',
      branch: 'feat/k12',
      started: startedAgo(minutes + 2),
      now: { state: 'done', at: startedAgo(minutes), outcome: 'ok' },
    });
  };
  const soon = await world({ prep: finished(5) });
  assert.equal(soon.card?.kind, 'work');
  const late = await world({ prep: finished(180) });
  assert.equal(late.card?.kind, 'work', 'no cutoff: the latest started run still places it');
  assert.equal(late.card?.story?.id, 'acme-widgets-7');
});

test('a started backlog item with no story: the session card sits on the item’s branch and carries it and its runs', async () => {
  const { card, id } = await world({
    prep: (home, sid) => {
      const store = new BacklogStore(home);
      const made = store.add({ title: 'The item', repo: 'acme/widgets' });
      store.start(made.id, { branch: 'feat/item', repo: 'acme/widgets' });
      registerRuns(home, {
        sid,
        name: 'ou-item',
        kind: 'author',
        card: made.id,
        repo: 'acme/widgets',
        branch: 'feat/item',
        started: startedAgo(3),
      });
    },
  });
  assert.equal(card?.kind, 'session');
  assert.equal(card?.branch, 'feat/item');
  assert.equal(card?.from_backlog?.[0]?.title, 'The item');
  assert.equal(card?.agents.length, 1, 'the run rides on it');
  assert.equal(card?.column, 'working');
  assert.equal(card?.sessions[0].id, id);
  assert.equal(card?.sessions[0].branch, 'develop', 'the session view keeps its own checkout');
});

test('an open self run on a card (agent start --self --card) places the session there', async () => {
  const { card } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: `self-${sid.slice(0, 6)}`,
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(5),
      });
    },
  });
  assert.equal(card?.kind, 'work');
  assert.equal(card?.story?.id, 'acme-widgets-7');
});

test('a card in another repo is joined too, in that repo’s lane', async () => {
  const { card } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-gadgets-9', 'acme/gadgets', 9, 'feat/g');
      registerRuns(home, {
        sid,
        name: 'ou-gadget',
        kind: 'author',
        card: 'ic_gadgetcard001',
        repo: 'acme/gadgets',
        branch: 'feat/g',
        started: startedAgo(5),
      });
    },
  });
  assert.equal(card?.kind, 'work');
  assert.equal(card?.lane, 'acme/gadgets');
});

test('open runs on two cards leave the session on a card of its own', async () => {
  const { card } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(
        home,
        {
          sid,
          name: 'ou-a',
          kind: 'author',
          card: 'ic_k12card000001',
          repo: 'acme/widgets',
          branch: 'feat/k12',
          started: startedAgo(5),
        },
        {
          sid,
          name: 'ou-b',
          kind: 'author',
          card: 'ic_other0000001',
          repo: 'acme/widgets',
          branch: 'feat/other',
          started: startedAgo(5),
        },
      );
    },
  });
  assert.equal(card?.kind, 'session');
  assert.equal(card?.branch, 'develop');
});

test('a session with no run naming a card is unchanged', async () => {
  const { card } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, { sid, name: 'ou-plain', kind: 'author', started: startedAgo(5) });
    },
  });
  assert.equal(card?.kind, 'session');
});

test('an unusable registry file beside the session changes nothing: it keeps its own card', async () => {
  const { card } = await world({
    prep: (home, sid, sessions) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: 'ou-open',
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(5),
      });
      const other = liveChild();
      after(other.stop);
      writeFileSync(
        path.join(sessions, `${other.pid}.json`),
        '{"pid": 1, "sessionId": "eeeeeeee-aa',
      );
    },
  });
  assert.equal(card?.kind, 'session');
});

test('a branchless helper run on its own card is no second card: the session keeps its home', () => {
  const agents = [
    run('aaaaaaa1', 'ou-crit', 'running', { ended: null, kind: 'critic' }),
    run('aaaaaaa1', 'ou-help', 'running', {
      ended: null,
      kind: 'helper',
      card: 'ic_helper000001',
      branch: null,
    }),
  ];
  assert.equal(homes(agents).get('aaaaaaa1')?.card, 'ic_card00000001');
  // a newer branchless run does not take the latest-card place from an earlier run on a card that has a branch
  const finished = [
    run('aaaaaaa1', 'ou-crit', 'done', { ended: ago(10), lastEvent: ago(10) }),
    run('aaaaaaa1', 'ou-help', 'done', {
      ended: ago(2),
      lastEvent: ago(2),
      kind: 'helper',
      card: 'ic_helper000001',
      branch: null,
    }),
  ];
  assert.equal(homes(finished).get('aaaaaaa1')?.card, 'ic_card00000001');
  // two cards that both give a place are still ambiguous
  const two = [
    run('aaaaaaa1', 'ou-one', 'running', { ended: null }),
    run('aaaaaaa1', 'ou-two', 'running', { ended: null, card: 'ic_card00000002' }),
    run('aaaaaaa1', 'ou-help', 'running', { ended: null, card: 'ic_helper000001', branch: null }),
  ];
  assert.equal(homes(two).size, 0);
});

test('a joined session and the session checked out on the card’s branch are one session card', async () => {
  const { cards, card, id, alsoId } = await world({
    also: checkoutOf('widgets', 'feat/item'),
    prep: (home, sid) => {
      const store = new BacklogStore(home);
      const made = store.add({ title: 'The item', repo: 'acme/widgets' });
      store.start(made.id, { branch: 'feat/item', repo: 'acme/widgets' });
      registerRuns(home, {
        sid,
        name: 'review-item',
        kind: 'critic',
        card: made.id,
        repo: 'acme/widgets',
        branch: 'feat/item',
        started: startedAgo(3),
      });
    },
  });
  const sessionCards = cards.filter((one) => one.kind === 'session');
  assert.equal(sessionCards.length, 1, 'one card for the branch');
  assert.equal(card, sessionCards[0]);
  assert.deepEqual(card?.sessions.map((one) => one.id).sort(), [id, alsoId].sort());
  assert.equal(card?.from_backlog?.[0]?.title, 'The item');
  assert.equal(card?.agents.length, 1);
  assert.notEqual(card?.column, 'thinking');
});

/** A work card with a story, and a session on develop whose one self run on it is as `run` says. */
const selfRunWorld = (
  run: { started: number; ended: number | null },
  says?: 'working' | 'waiting' | 'idle',
  over: Partial<WorldOptions> = {},
) =>
  world({
    ...over,
    says,
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: `self-${sid.slice(0, 6)}`,
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(run.started),
        ...(run.ended === null
          ? {}
          : { now: { state: 'done' as const, at: startedAgo(run.ended), outcome: 'ok' } }),
      });
    },
  });

test('a session an open run placed on a card decides its column: busy is Working, idle is Waiting', async () => {
  const busy = await selfRunWorld({ started: 10, ended: null });
  assert.equal(busy.card?.kind, 'work');
  assert.equal(busy.card?.column, 'working');
  assert.equal(busy.card?.sessions[0]?.listed, undefined);
  const idle = await selfRunWorld({ started: 10, ended: null }, 'waiting');
  assert.equal(idle.card?.column, 'waiting');
});

test('a session a finished run placed on a card is listed there and does not decide its column, however long ago it ended', async () => {
  for (const ended of [5, 180]) {
    for (const says of ['working', 'idle'] as const) {
      const { card, id } = await selfRunWorld({ started: ended + 5, ended }, says);
      const label = `${ended} minutes ago, ${says}`;
      assert.equal(card?.kind, 'work', label);
      assert.equal(card?.column, 'pr_open', label);
      assert.equal(card?.sessions.find((one) => one.id === id)?.listed, true, label);
      assert.equal(card?.sessions.find((one) => one.id === id)?.thinking, undefined, label);
    }
  }
});

test('a finished run’s session on its own checkout of the card’s branch still decides the column', async () => {
  const { card, id } = await world({
    cwd: checkoutOf('widgets', 'feat/k12'),
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: 'story-k12',
        kind: 'storyteller',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(185),
        now: { state: 'done', at: startedAgo(180), outcome: 'ok' },
      });
    },
  });
  assert.equal(card?.column, 'working');
  assert.equal(card?.sessions.find((one) => one.id === id)?.listed, undefined);
});

test('a session with a self run, checked out on the card’s branch, is listed there once the run ends', async () => {
  const { card, id } = await world({
    cwd: checkoutOf('widgets', 'feat/k12'),
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: `self-${sid.slice(0, 6)}`,
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(185),
        now: { state: 'done', at: startedAgo(180), outcome: 'ok' },
      });
    },
  });
  assert.equal(card?.column, 'pr_open');
  assert.equal(card?.sessions.find((one) => one.id === id)?.listed, true);
});

test('a reopened card stays in the Backlog: an old finished run’s session does not move it', async () => {
  const { cards, id } = await world({
    prep: (home, sid) => {
      const store = new BacklogStore(home);
      const made = store.add({ title: 'The item', repo: 'acme/widgets', branch: 'feat/item' });
      store.start(made.id, { branch: 'feat/item', repo: 'acme/widgets' });
      registerRuns(home, {
        sid,
        name: 'ou-item',
        kind: 'author',
        card: made.id,
        repo: 'acme/widgets',
        branch: 'feat/item',
        started: startedAgo(300),
        now: { state: 'done', at: startedAgo(290), outcome: 'ok' },
      });
      store.drop(made.id);
      store.reopen(made.id);
    },
  });
  const item = cards.find((one) => one.title === 'The item');
  assert.equal(item?.kind, 'backlog');
  assert.equal(item?.column, 'backlog');
  assert.equal(item?.sessions.length, 0);
  const own = cards.find((one) => one.sessions.some((view) => view.id === id));
  assert.notEqual(own?.column, 'working');
});

test('an open branchless helper on its own card does not stop the join', async () => {
  const { card } = await world({
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(
        home,
        {
          sid,
          name: 'review-k12',
          kind: 'critic',
          card: 'ic_k12card000001',
          repo: 'acme/widgets',
          branch: 'feat/k12',
          started: startedAgo(4),
        },
        {
          sid,
          name: 'look-up',
          kind: 'helper',
          card: 'ic_helper000001',
          started: startedAgo(2),
        },
      );
    },
  });
  assert.equal(card?.kind, 'work');
  assert.equal(card?.story?.id, 'acme-widgets-7');
});

/** A started card with no story and no PR (or a merged PR), its author (and critic) finished 3 h ago, and a session on develop. */
function finishedCardWorld(
  phase: 'ready' | 'checks' | 'merged',
  says: 'working' | 'waiting' | 'idle',
  over: Partial<WorldOptions> = {},
) {
  return world({
    ...over,
    says,
    prep: (home, sid) => {
      const store = new BacklogStore(home);
      const made = store.add({ title: 'The item', repo: 'acme/widgets' });
      store.start(made.id, { branch: 'feat/item', repo: 'acme/widgets' });
      const finished = { state: 'done' as const, at: startedAgo(180), outcome: 'ok' };
      registerRuns(
        home,
        {
          sid,
          name: 'ou-item',
          kind: 'author',
          card: made.id,
          repo: 'acme/widgets',
          branch: 'feat/item',
          started: startedAgo(200),
          now: { ...finished, result: { commit: 'abc1234', branch: 'feat/item' } },
        },
        ...(phase === 'checks'
          ? []
          : [
              {
                sid,
                name: 'review-item',
                kind: 'critic' as const,
                card: made.id,
                repo: 'acme/widgets',
                branch: 'feat/item',
                started: startedAgo(185),
                now: { ...finished, at: startedAgo(181), findings: 0 },
              },
            ]),
      );
      if (phase === 'merged') {
        const hoursAgo = (hours: number) => new Date(NOW_MS - hours * 3600000).toISOString();
        prStory(home, 'acme-widgets-12', 'acme/widgets', 12, 'feat/item', {
          'merged.json': { at: hoursAgo(0.25), why: 'merged', merged_at: hoursAgo(0.5) },
        });
      }
    },
  });
}

const SESSION_COLUMN = { working: 'thinking', waiting: 'waiting', idle: 'idle' } as const;
const OWN_COLUMN = { ready: 'ready', checks: 'checks', merged: 'done' } as const;

test('a finished claim joins only existing open work: with none the session keeps its own checkout and the card its own column', async () => {
  for (const phase of ['ready', 'checks', 'merged'] as const) {
    for (const says of ['idle', 'working', 'waiting'] as const) {
      const { cards, id } = await finishedCardWorld(phase, says);
      const label = `${phase}, session ${says}`;
      const own = cards.find((one) => one.sessions.some((view) => view.id === id));
      assert.equal(own?.kind, 'session', label);
      assert.equal(own?.branch, 'develop', label);
      assert.equal(own?.column, SESSION_COLUMN[says], label);
      assert.equal(own?.sessions[0]?.listed, undefined, label);
      const card = cards.find((one) => one.kind !== 'session');
      assert.equal(card?.column, OWN_COLUMN[phase], label);
      assert.equal(card?.sessions.length, 0, label);
    }
  }
});

test('a session waiting on you that only a finished run placed on open work has a card of its own in Waiting; a busy or idle one is only listed', async () => {
  for (const says of ['working', 'idle', 'waiting'] as const) {
    const { cards, card, id } = await selfRunWorld({ started: 185, ended: 180 }, says);
    const work = cards.find((one) => one.kind === 'work');
    assert.equal(work?.column, 'pr_open', says);
    if (says === 'waiting') {
      assert.equal(card?.kind, 'session', says);
      assert.equal(card?.column, 'waiting', says);
      assert.equal(work?.sessions.length, 0, says);
    } else {
      assert.equal(card, work, says);
      assert.equal(work?.sessions.find((one) => one.id === id)?.listed, true, says);
    }
  }
});

test('a self-registered session on the card’s branch that waits on you has a card of its own in Waiting', async () => {
  const { cards, id } = await world({
    cwd: checkoutOf('widgets', 'feat/k12'),
    says: 'waiting',
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: `self-${sid.slice(0, 6)}`,
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(185),
        now: { state: 'done', at: startedAgo(180), outcome: 'ok' },
      });
    },
  });
  const own = cards.find((one) => one.sessions.some((view) => view.id === id));
  assert.equal(own?.kind, 'session');
  assert.equal(own?.column, 'waiting');
  assert.equal(cards.find((one) => one.kind === 'work')?.column, 'pr_open');
});

test('a session with an open run never falls through to a finished run’s card, also when the open run’s card has no branch', () => {
  const agents = [
    run('aaaaaaa1', 'ou-old', 'done', {
      ended: ago(60 * 72),
      card: 'ic_card00000002',
      branch: 'feat/b',
    }),
    run('aaaaaaa1', 'ou-open', 'running', {
      ended: null,
      started: ago(5),
      card: 'ic_branchless01',
      branch: null,
    }),
  ];
  assert.equal(homes(agents).size, 0);
});

test('a finished claim is the latest started run’s card only: once it landed or was dropped no older card takes the session', () => {
  const older = run('aaaaaaa1', 'ou-old', 'done', {
    started: ago(60 * 72),
    ended: ago(60 * 71),
    card: 'bl_item0000002',
    branch: 'feat/b',
  });
  const latest = run('aaaaaaa1', 'ou-new', 'done', {
    started: ago(60),
    ended: ago(50),
    card: 'bl_item0000001',
  });
  const stored = (over: Partial<BacklogItem>) => [
    item({ id: 'bl_item0000002', branch: 'feat/b' }),
    item(over),
  ];
  assert.equal(homes([older, latest], stored({})).get('aaaaaaa1')?.card, 'bl_item0000001');
  for (const over of [{ state: 'dropped' }, { landed_at: '2026-10-26T18:00:00Z' }] as const) {
    assert.equal(homes([older, latest], stored(over)).size, 0, JSON.stringify(over));
  }
});

test('a listed session does not choose the card’s line, click target or since, and the one that decides does', async () => {
  const { placeCards } = await import('../src/stages/cards.ts');
  const view = (id: string, over: Record<string, unknown>) => ({
    id,
    status: 'working',
    detail: id,
    since: '2026-11-03T10:00:00Z',
    ...over,
  });
  const listed = view('LISTED', { listed: true, since: '2026-11-01T10:00:00Z' });
  const asking = (id: string, over: Record<string, unknown> = {}) =>
    view(id, { status: 'waiting', ...over });
  const card = (sessions: unknown[]) =>
    ({
      id: 'c',
      kind: 'work',
      repo: 'acme/widgets',
      branch: null,
      pr: null,
      sessions,
      agents: [],
    }) as unknown as BoardCard;
  const working = card([listed, view('DECIDES', {})]);
  placeCards([working], new Map());
  assert.equal(working.column, 'working');
  assert.equal(working.detail, 'DECIDES');
  assert.equal(working.since, '2026-11-03T10:00:00Z');
  const waiting = card([asking('LISTED', { listed: true }), asking('DECIDES')]);
  placeCards([waiting], new Map());
  assert.equal(waiting.column, 'waiting');
  assert.equal(waiting.detail, 'DECIDES');
  assert.equal(waiting.since, '2026-11-03T10:00:00Z');
  const erring = card([
    view('LISTED', { listed: true, status: 'error' }),
    view('DECIDES', { status: 'error' }),
  ]);
  placeCards([erring], new Map());
  assert.equal(erring.column, 'error');
  assert.equal(erring.detail, 'DECIDES');
  const resting = card([
    view('LISTED', { listed: true, status: 'idle' }),
    view('DECIDES', { status: 'idle' }),
  ]);
  placeCards([resting], new Map());
  assert.equal(resting.detail, 'DECIDES');
});

test('the click target of a card is the session that decides, not a listed busy one', async () => {
  const { cards, id, alsoId } = await world({
    also: checkoutOf('widgets', 'feat/k12'),
    says: 'working',
    prep: (home, sid) => {
      prStory(home, 'acme-widgets-7', 'acme/widgets', 7, 'feat/k12');
      registerRuns(home, {
        sid,
        name: `self-${sid.slice(0, 6)}`,
        kind: 'author',
        card: 'ic_k12card000001',
        repo: 'acme/widgets',
        branch: 'feat/k12',
        started: startedAgo(185),
        now: { state: 'done', at: startedAgo(180), outcome: 'ok' },
      });
    },
    alsoSays: 'idle',
  });
  const work = cards.find((one) => one.kind === 'work');
  assert.equal(work?.sessions.find((one) => one.id === id)?.listed, true);
  assert.equal(work?.focus_session, alsoId);
});

/** A started card whose author finished 3 h ago and a session on develop, on work that gets no card of its own: someone else's open PR, or a local story a check marked done (only `pr` and `delivered` count, a hand mark does not) with no PR. */
function workWithoutCardWorld(
  kind: 'foreign-pr' | 'marked-done',
  says: 'working' | 'waiting' | 'idle',
  learned: LearnedCards[],
  over: Partial<WorldOptions> = {},
) {
  const foreign = fakeWatcher(
    [prInfo(9, { branch: 'feat/item', mine: false, author: 'someone' })],
    { 'acme/widgets@feat/item': { number: 9, state: 'open', merged_at: null } },
  );
  return world({
    ...over,
    says,
    learned,
    watcher: kind === 'foreign-pr' ? foreign.watcher : undefined,
    prep: (home, sid) => {
      const store = new BacklogStore(home);
      const made = store.add({ title: 'The item', repo: 'acme/widgets' });
      store.start(made.id, { branch: 'feat/item', repo: 'acme/widgets' });
      if (kind === 'marked-done') {
        localStory(
          home,
          'local-item',
          checkoutOf('widgets', 'feat/item'),
          'feat/item',
          {},
          {
            'review.json': { mark: { at: '2026-10-26T14:00:00Z', by: 'delivered' } },
            'position.json': { at: '2099-01-01T00:00:00Z' },
          },
        );
      }
      registerRuns(home, {
        sid,
        name: 'ou-item',
        kind: 'author',
        card: made.id,
        repo: 'acme/widgets',
        branch: 'feat/item',
        started: startedAgo(200),
        now: { state: 'done', at: startedAgo(180), outcome: 'ok' },
      });
    },
  });
}

test('a finished claim on work that gets no card without it leaves the session on a card of its own, busy, idle or waiting', async () => {
  for (const kind of ['foreign-pr', 'marked-done'] as const) {
    for (const says of ['working', 'idle', 'waiting'] as const) {
      const learned: LearnedCards[] = [];
      const { cards, id } = await workWithoutCardWorld(kind, says, learned);
      const label = `${kind}, session ${says}`;
      assert.deepEqual(sessionsOnceProblems({ cards, live: [id], setAside: new Set() }), [], label);
      assert.ok(
        !learned.some((one) =>
          one.cards.some((card) => card.session === id && card.branch === 'feat/item'),
        ),
        `${label}: the keeper is not told the session is on the card's branch`,
      );
      const carrying = cards.filter((one) => one.sessions.some((view) => view.id === id));
      assert.equal(carrying.length, 1, label);
      assert.equal(carrying[0]?.kind, 'session', label);
      assert.equal(carrying[0]?.branch, 'develop', label);
      assert.equal(carrying[0]?.column, SESSION_COLUMN[says], label);
      assert.equal(carrying[0]?.sessions[0]?.listed, undefined, label);
      assert.ok(
        !cards.some((one) => one.kind === 'work'),
        `${label}: a listed session keeps no work alive`,
      );
    }
  }
});

const isoAgo = (minutes: number) => ago(minutes).toISOString();

type StoredRow = Record<string, unknown> & { ago: number };

/** Writes the stored cards' rows, each stamped as `at` says (minutes ago) so the card's times match the stories' and runs'. */
function storeRows(home: string, rows: StoredRow[]): void {
  writeFileSync(
    path.join(home, 'backlog.jsonl'),
    rows
      .map(({ ago: minutes, ...row }) => JSON.stringify({ by: 'cli', at: isoAgo(minutes), ...row }))
      .join('\n') + '\n',
  );
}

const ITEM = { repo: 'acme/widgets', branch: 'feat/item' };

/** The new card's author, finished 70 minutes ago on feat/item, for the session `sid`. */
const newCardRun = (home: string, sid: string, card: string, started = 140): void => {
  registerRuns(home, {
    sid,
    name: 'ou-item',
    kind: 'author',
    card,
    ...ITEM,
    started: startedAgo(started),
    now: { state: 'done', at: startedAgo(70), outcome: 'ok' },
  });
};

type Shape = (says: 'working' | 'waiting' | 'idle') => ReturnType<typeof world>;

const shapeOf =
  (prep: WorldOptions['prep'], over: Partial<WorldOptions> = {}): Shape =>
  (says) =>
    world({ ...over, says, prep, compare: true, detail: 'its own line' });

/** The old card on the branch landed `landedAgo` minutes ago with its local story (told at 240) unreviewed; a new card took the branch and its author finished. */
const reusedBranch = (landedAgo: number): Shape =>
  shapeOf((home, sid) => {
    storeRows(home, [
      { ago: 360, op: 'add', id: 'bl_olditem0001', title: 'Old pass', ...ITEM },
      { ago: 360, op: 'start', id: 'bl_olditem0001', ...ITEM },
      { ago: landedAgo, op: 'done', id: 'bl_olditem0001', sha: 'd'.repeat(40) },
      { ago: 150, op: 'add', id: 'bl_newitem0001', title: 'New pass', ...ITEM },
      { ago: 140, op: 'start', id: 'bl_newitem0001', ...ITEM },
    ]);
    localStory(home, 'story-old', checkoutOf('widgets', 'feat/item'), 'feat/item', {
      built_at: isoAgo(240),
    });
    newCardRun(home, sid, 'bl_newitem0001');
  });

/** An open card added with its branch, its author finished, a story told before the card was set aside or reopened. */
const markedAfterStory = (marks: StoredRow[], started = true): Shape =>
  shapeOf((home, sid) => {
    storeRows(home, [
      { ago: 400, op: 'add', id: 'bl_newitem0001', title: 'New pass', ...ITEM },
      ...(started ? [{ ago: 399, op: 'start', id: 'bl_newitem0001', ...ITEM }] : []),
      ...marks,
    ]);
    localStory(home, 'story-old', checkoutOf('widgets', 'feat/item'), 'feat/item', {
      built_at: isoAgo(250),
    });
    newCardRun(home, sid, 'bl_newitem0001', 300);
  });

const SHAPES: Record<string, Shape> = {
  'a branch reused after a landing, the old story unreviewed, landed outside the Done hour':
    reusedBranch(180),
  'a branch reused after a landing, the old story unreviewed, landed inside the Done hour':
    reusedBranch(30),
  'a someday card with an earlier story': markedAfterStory(
    [{ ago: 200, op: 'someday', id: 'bl_newitem0001', on: true }],
    false,
  ),
  'a dropped and reopened card with an earlier story': markedAfterStory([
    { ago: 200, op: 'drop', id: 'bl_newitem0001' },
    { ago: 190, op: 'reopen', id: 'bl_newitem0001' },
  ]),
  'someone else’s PR': (says) =>
    workWithoutCardWorld('foreign-pr', says, [], { compare: true, detail: 'its own line' }),
  'a story a check marked done': (says) =>
    workWithoutCardWorld('marked-done', says, [], { compare: true, detail: 'its own line' }),
  'a merged PR': (says) =>
    finishedCardWorld('merged', says, { compare: true, detail: 'its own line' }),
  'a card with no story or PR': (says) =>
    finishedCardWorld('ready', says, { compare: true, detail: 'its own line' }),
  'a card built and checked, no story or PR': (says) =>
    finishedCardWorld('checks', says, { compare: true, detail: 'its own line' }),
  'a PR story on the card (the session is listed)': (says) =>
    selfRunWorld({ started: 185, ended: 180 }, says, { compare: true, detail: 'its own line' }),
};

test('a session a finished run claims changes no card but its own row, in every shape, busy, idle or waiting', async () => {
  const found: string[] = [];
  for (const [shape, build] of Object.entries(SHAPES)) {
    for (const says of ['working', 'idle', 'waiting'] as const) {
      const built = await build(says);
      found.push(
        ...[
          ...sessionChangesNothingProblems({
            withSession: built.cards as unknown as ComparedCard[],
            without: built.without as unknown as ComparedCard[],
            session: built.id,
          }),
          ...sessionsOnceProblems({ cards: built.cards, live: [built.id], setAside: new Set() }),
        ].map((problem) => `${shape}, session ${says}: ${problem}`),
      );
    }
  }
  assert.deepEqual(found, []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, runCli, tmp } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { landItems, recordedTips } from '@once-upon-a-diff/state/queues/backlog/landing';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

const SID = 'abcdef01';
const minute = (minutes: number) => new Date(Date.parse('2026-11-03T15:00:00Z') + minutes * 60000);

/** A repo on main with a 30-line a.txt, and helpers to commit on a branch and pick onto another. */
function world() {
  const repo = tmp('land-repo');
  git(repo, 'init', '-q', '-b', 'main');
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  writeFileSync(path.join(repo, 'a.txt'), lines.join('\n') + '\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const home = tmp('land-home');
  /** commits line n := text on the checked-out branch */
  const edit = (line: number, text: string, subject = text) => {
    const file = path.join(repo, 'a.txt');
    const all = readFileSync(file, 'utf8').split('\n');
    all[line - 1] = text;
    writeFileSync(file, all.join('\n'));
    git(repo, 'commit', '-q', '-am', subject);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const branch = (name: string, from = base) => git(repo, 'checkout', '-q', '-B', name, from);
  const store = new BacklogStore(home);
  const registry = new AgentRegistry(home);
  let clock = 0;
  /** one agent run on a card: start (naming the card) then finish with a commit (and the card, unless `card` is false) */
  const run = (
    name: string,
    card: string,
    commit: string | null,
    { named = true }: { named?: boolean } = {},
  ) => {
    registry.start({
      name,
      sid: SID,
      kind: 'author',
      task: 'build',
      card,
      at: minute(clock++),
    });
    registry.finish(name, {
      sid: SID,
      result: { commit, card: named ? card : null },
      at: minute(clock++),
    });
  };
  const land = (items: BacklogStore, from: string, head: string, picked: string[] = []) =>
    landItems({
      repo,
      repoName: 'acme/widgets',
      items: items.items(),
      tips: recordedTips(registry.events()),
      range: {
        from,
        to: head,
        picked,
      },
      agents: registry.agents(),
    });
  return { repo, base, home, edit, branch, store, registry, run, land };
}

test('a branch name that matches is not a landing: the card stays open when its commit did not deploy', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build x', repo: 'acme/widgets' });
  lab.store.start(item.id, { branch: 'feat/x', repo: 'acme/widgets' });
  lab.branch('feat/x');
  const tip = lab.edit(3, 'x change');
  lab.run('ou-x', item.id, tip);
  // main gets some other commit, and another branch of the same name elsewhere would change nothing
  lab.branch('main');
  const other = lab.edit(20, 'other change');
  const found = lab.land(lab.store, lab.base, other);
  assert.deepEqual(found.landed, []);
  assert.match(found.open[0].why, /not in this deploy/);
  assert.equal(found.open[0].item.id, item.id);
});

test('a fast-forward deploy lands the card whose tip is in the range, a short sha as recorded', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build y', repo: 'acme/widgets' });
  lab.branch('feat/y');
  const tip = lab.edit(3, 'y change');
  lab.run('ou-y', item.id, tip.slice(0, 9));
  const found = lab.land(lab.store, lab.base, tip);
  assert.deepEqual(
    found.landed.map((one) => [one.item.id, one.sha]),
    [[item.id, tip]],
    'a card with a run and no start lands too',
  );
  // a tip that was already live before the range is not this deploy's
  assert.deepEqual(lab.land(lab.store, tip, tip).landed, []);
});

test('a cherry-picked card lands as the picked commit, by patch', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build z', repo: 'acme/widgets' });
  lab.branch('feat/z');
  const tip = lab.edit(3, 'z change');
  lab.run('ou-z', item.id, tip);
  lab.branch('main');
  lab.edit(25, 'unrelated');
  git(lab.repo, 'cherry-pick', tip);
  const picked = git(lab.repo, 'rev-parse', 'HEAD');
  assert.notEqual(picked, tip);
  const found = lab.land(lab.store, lab.base, 'HEAD');
  assert.deepEqual(
    found.landed.map((one) => [one.item.id, one.sha]),
    [[item.id, picked]],
  );
});

test('a rebased tip (same patch, new sha) in a fast-forward range lands', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build r', repo: 'acme/widgets' });
  lab.branch('feat/r');
  const tip = lab.edit(3, 'r change');
  lab.run('ou-r', item.id, tip);
  lab.branch('main');
  lab.edit(25, 'moved on');
  git(lab.repo, 'checkout', '-q', 'feat/r');
  git(lab.repo, 'rebase', '-q', 'main');
  const rebased = git(lab.repo, 'rev-parse', 'HEAD');
  assert.notEqual(rebased, tip);
  const found = lab.land(lab.store, lab.base, rebased);
  assert.deepEqual(
    found.landed.map((one) => one.sha),
    [rebased],
  );
});

test('an amended tip is tracked: two runs, the newer commit is the card’s', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build a', repo: 'acme/widgets' });
  lab.branch('feat/a');
  const first = lab.edit(3, 'a change');
  lab.run('ou-a', item.id, first);
  // a fix round: a new run amends the commit and finishes again
  git(lab.repo, 'commit', '-q', '--amend', '-m', 'a change, fixed', '--allow-empty');
  writeFileSync(path.join(lab.repo, 'b.txt'), 'fix\n');
  git(lab.repo, 'add', '.');
  git(lab.repo, 'commit', '-q', '--amend', '--no-edit');
  const second = git(lab.repo, 'rev-parse', 'HEAD');
  assert.notEqual(second, first);
  lab.run('ou-a', item.id, second);
  assert.equal(recordedTips(lab.registry.events()).get(item.id), second);
  // only the old commit is deployed: the card is not landed
  const old = lab.land(lab.store, lab.base, first);
  assert.deepEqual(old.landed, []);
  assert.match(old.open[0].why, /not in this deploy/);
  // the new one deployed: it is
  assert.equal(lab.land(lab.store, lab.base, second).landed[0].sha, second);
});

test('a finish with no --card takes its run’s start card; a finish with no commit clears nothing', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build c', repo: 'acme/widgets' });
  lab.branch('feat/c');
  const tip = lab.edit(3, 'c change');
  lab.run('ou-c', item.id, tip, { named: false });
  lab.run('ou-c', item.id, null, { named: false });
  assert.equal(recordedTips(lab.registry.events()).get(item.id), tip);
  assert.equal(lab.land(lab.store, lab.base, tip).landed[0].item.id, item.id);
});

test('a batch pick whose context changed lands as the same change, and through the picked sha; an empty commit never matches an empty one', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build p', repo: 'acme/widgets' });
  // the branch's change sits next to a line that main changes: the pick still applies, with different context
  lab.branch('feat/p');
  const tip = lab.edit(10, 'p change');
  lab.run('ou-p', item.id, tip);
  lab.branch('main');
  lab.edit(12, 'neighbour');
  git(lab.repo, 'cherry-pick', tip);
  const picked = git(lab.repo, 'rev-parse', 'HEAD');
  const byPatch = lab.land(lab.store, lab.base, picked);
  assert.equal(
    byPatch.landed[0]?.sha,
    picked,
    'the context is not compared: the same change lands',
  );
  const viaPicked = lab.land(lab.store, lab.base, picked, [tip]);
  assert.equal(viaPicked.landed[0].item.id, item.id);
  assert.equal(viaPicked.landed[0].sha, picked, 'the commit that went live, not the branch commit');

  const empty = lab.store.add({ title: 'Build e', repo: 'acme/widgets' });
  lab.branch('feat/e');
  git(lab.repo, 'commit', '-q', '--allow-empty', '-m', 'empty one');
  const emptyTip = git(lab.repo, 'rev-parse', 'HEAD');
  lab.run('ou-e', empty.id, emptyTip);
  lab.branch('main', picked);
  git(lab.repo, 'commit', '-q', '--allow-empty', '-m', 'empty two');
  const found = lab.land(lab.store, picked, 'HEAD');
  assert.ok(
    !found.landed.some((one) => one.item.id === empty.id),
    'an empty commit is not a match',
  );
});

test('a batch pick whose patch is unchanged records the pick, not the branch commit', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build q', repo: 'acme/widgets' });
  lab.branch('feat/q');
  const tip = lab.edit(3, 'q change');
  lab.run('ou-q2', item.id, tip);
  lab.branch('main');
  lab.edit(25, 'unrelated');
  git(lab.repo, 'cherry-pick', tip);
  const picked = git(lab.repo, 'rev-parse', 'HEAD');
  const found = lab.land(lab.store, lab.base, 'HEAD', [tip]);
  assert.equal(found.landed[0].sha, picked);
  assert.notEqual(found.landed[0].sha, tip);
});

test('a card whose agent is still running is "still in progress", not "finished without a tip"', () => {
  const lab = world();
  const busy = lab.store.add({ title: 'Busy', repo: 'acme/widgets' });
  lab.registry.start({
    name: 'ou-busy',
    sid: SID,
    kind: 'author',
    task: 'build',
    card: busy.id,
    at: new Date(),
  });
  const done = lab.store.add({ title: 'Done unmatched', repo: 'acme/widgets' });
  lab.run('ou-fin', done.id, null);
  lab.branch('feat/b');
  const tip = lab.edit(3, 'b change');
  const found = lab.land(lab.store, lab.base, tip);
  const why = new Map(found.open.map((one) => [one.item.id, one.why]));
  assert.match(why.get(busy.id) ?? '', /still in progress/);
  assert.doesNotMatch(why.get(done.id) ?? '', /still in progress/);
  assert.match(why.get(done.id) ?? '', /no recorded tip/);
});

test('"still in progress" reads the card’s runs: a fix round that is not the first run counts', () => {
  const lab = world();
  const { item, tip } = (() => {
    const made = lab.store.add({ title: 'Fix round', repo: 'acme/widgets' });
    lab.branch('feat/f');
    return { item: made, tip: lab.edit(3, 'f change') };
  })();
  const now = Date.now();
  const run = (when: number) =>
    lab.registry.start({
      name: 'ou-fix',
      sid: SID,
      kind: 'author',
      task: 'b',
      card: item.id,
      at: new Date(when),
    });
  run(now - 120000);
  lab.registry.finish('ou-fix', { sid: SID, at: new Date(now - 60000) });
  run(now);
  const found = lab.land(lab.store, lab.base, tip);
  assert.match(found.open.find((one) => one.item.id === item.id)?.why ?? '', /still in progress/);
});

/** a card with the deploy range ready so its reason can be read */
function workedCard(lab: ReturnType<typeof world>) {
  const item = lab.store.add({ title: 'Worked', repo: 'acme/widgets' });
  lab.branch('feat/c');
  const tip = lab.edit(3, 'c change');
  return { item, tip };
}

test('"still in progress" is about the run that names the card, not a later run of the same agent', () => {
  const lab = world();
  const { item, tip } = workedCard(lab);
  const now = Date.now();
  const start = (card: string, when: number) =>
    lab.registry.start({
      name: 'ou-again',
      sid: SID,
      kind: 'author',
      task: 'build',
      card,
      at: new Date(when),
    });
  // the card's run ends with no commit, then the same agent starts a run for another card
  start(item.id, now);
  lab.registry.finish('ou-again', { sid: SID, at: new Date(now + 60000) });
  start('bl_0123456789ab', now + 120000);
  const found = lab.land(lab.store, lab.base, tip);
  assert.match(found.open[0].why, /no recorded tip/);
  assert.doesNotMatch(found.open[0].why, /still in progress/);
});

test('"still in progress" is not said of a run that has gone stale', () => {
  const lab = world();
  const { item, tip } = workedCard(lab);
  const now = Date.now();
  // its last sign of life was 25 hours ago, and it never finished
  lab.registry.start({
    name: 'ou-crashed',
    sid: SID,
    kind: 'author',
    task: 'build',
    card: item.id,
    at: new Date(now - 25 * 3600 * 1000),
  });
  assert.match(lab.land(lab.store, lab.base, tip).open[0].why, /no recorded tip/);
  // a beat an hour ago is a sign of life
  lab.registry.beat('ou-crashed', {
    n: 1,
    of: 2,
    step: 'read',
    sid: SID,
    at: new Date(now - 3600 * 1000),
  });
  assert.match(lab.land(lab.store, lab.base, tip).open[0].why, /still in progress/);
});

test('a card on hold is paused, not exempt: a deploy lands it, done and drop clear the hold, a closed card takes none', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Cutover', repo: 'acme/widgets' });
  assert.equal(lab.store.hold(item.id, true, null, 'part of it ships elsewhere').hold, true);
  assert.equal(lab.store.hold(item.id, false).hold, false);
  lab.store.hold(item.id, true);
  lab.branch('feat/h');
  const tip = lab.edit(3, 'h change');
  lab.run('ou-h', item.id, tip);
  const landing = lab.land(lab.store, lab.base, tip);
  assert.deepEqual(
    landing.landed.map((one) => one.item.id),
    [item.id],
  );
  // a deploy's own landing clears the hold, as a hand-written done does
  const done = lab.store.done(item.id, { sha: tip.slice(0, 7) });
  assert.equal(done.landed_sha, tip.slice(0, 7));
  assert.equal(done.hold, false);
  assert.throws(() => lab.store.hold(item.id, true), /only a card still open or started/);
  // a drop clears it (so a reopen starts clean)
  const other = lab.store.add({ title: 'Other', repo: 'acme/widgets' });
  lab.store.hold(other.id, true, null, 'later');
  const dropped = lab.store.drop(other.id);
  assert.deepEqual([dropped.hold, dropped.hold_reason], [false, null]);
  assert.equal(lab.store.reopen(other.id).hold, false);
});

test('a card on hold is not reported as still open when a deploy leaves it out: it is paused', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Paused', repo: 'acme/widgets' });
  lab.store.start(item.id, { branch: 'feat/p', repo: 'acme/widgets' });
  lab.store.hold(item.id, true);
  lab.branch('feat/q');
  const tip = lab.edit(3, 'q change');
  lab.run('ou-p', item.id, null);
  const result = lab.land(lab.store, lab.base, tip);
  assert.deepEqual([result.landed, result.open], [[], []]);
  lab.store.hold(item.id, false);
  assert.equal(lab.land(lab.store, lab.base, tip).open.length, 1);
});

test('a card with a run and no tip, or a tip from another repo, is reported and left alone', () => {
  const lab = world();
  const none = lab.store.add({ title: 'No tip', repo: 'acme/widgets' });
  lab.run('ou-n', none.id, null);
  const foreign = lab.store.add({ title: 'Elsewhere', repo: 'acme/widgets' });
  lab.run('ou-f', foreign.id, 'deadbeefdeadbeef');
  const other = lab.store.add({ title: 'Other repo', repo: 'acme/gadgets' });
  lab.run('ou-g', other.id, null);
  lab.branch('feat/n');
  const tip = lab.edit(3, 'n change');
  const found = lab.land(lab.store, lab.base, tip);
  assert.deepEqual(found.landed, []);
  assert.deepEqual(
    found.open.map((one) => [one.item.id, one.why.split(' ')[0]]),
    [
      [none.id, 'no'],
      [foreign.id, 'tip'],
    ],
  );
  assert.match(found.open[1].why, /not a commit of this repo/);
});

test('the CLI: land marks and reports without a branch, --dry-run writes nothing, done --branch is gone', async () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build cli', repo: 'acme/widgets' });
  const quiet = lab.store.add({ title: 'Quiet', repo: 'acme/widgets' });
  lab.run('ou-q', quiet.id, null);
  lab.branch('feat/cli');
  const tip = lab.edit(3, 'cli change');
  lab.run('ou-cli', item.id, tip);
  const args = ['backlog', 'land', '--from', lab.base, '--to', tip, '--by', 'deploy-local'];
  const dry = await runCli(lab.home, [...args, '--dry-run'], {}, lab.repo);
  assert.match(dry.stdout, new RegExp(`${item.id} would be done at ${tip}`));
  assert.equal(lab.store.items().find((one) => one.id === item.id)?.landed_at, null);
  const real = await runCli(lab.home, args, {}, lab.repo);
  assert.match(real.stdout, new RegExp(`${item.id} done at ${tip}`));
  assert.match(real.stdout, new RegExp(`${quiet.id} still open, no recorded tip`));
  const landed = lab.store.items().find((one) => one.id === item.id);
  assert.equal(landed?.landed_sha, tip);
  assert.equal(landed?.state, 'open');
  const gone = await runCli(lab.home, ['backlog', 'done', '--branch', 'feat/cli'], {}, lab.repo);
  assert.notEqual(gone.code, 0);
  assert.match(gone.stderr, /by ID/);
  const hold = await runCli(lab.home, ['backlog', 'hold', quiet.id], {}, lab.repo);
  assert.match(hold.stdout, /on hold.*backlog unhold/);
  assert.equal(lab.store.items().find((one) => one.id === quiet.id)?.hold, true);
});

test('a landed card is done whether its agent is still waiting or finished', async () => {
  const lab = world();
  const parked = lab.store.add({ title: 'Parked on review', repo: 'acme/widgets' });
  lab.store.start(parked.id, { branch: 'feat/w', repo: 'acme/widgets' });
  const finished = lab.store.add({ title: 'Finished', repo: 'acme/widgets' });
  lab.store.start(finished.id, { branch: 'feat/f', repo: 'acme/widgets' });
  lab.branch('feat/w');
  const first = lab.edit(3, 'w change');
  const tip = lab.edit(20, 'f change');
  // ou-wait records its commit, then a later run parks waiting on Eric's review; ou-fin finishes outright
  lab.registry.start({ name: 'ou-wait', sid: SID, kind: 'author', task: 'build', card: parked.id });
  lab.registry.finish('ou-wait', { sid: SID, result: { commit: first, card: parked.id } });
  lab.registry.start({ name: 'ou-wait', sid: SID, kind: 'author', task: 'fix round' });
  lab.registry.state('ou-wait', { sid: SID, state: 'waiting', outcome: 'parked on review' });
  lab.run('ou-fin', finished.id, tip);
  const real = await runCli(
    lab.home,
    ['backlog', 'land', '--from', lab.base, '--to', tip, '--by', 'deploy-local'],
    {},
    lab.repo,
  );
  assert.match(real.stdout, new RegExp(`${parked.id} done at ${first}`));
  assert.match(real.stdout, new RegExp(`${finished.id} done at ${tip}`));
  for (const [id, sha] of [
    [parked.id, first],
    [finished.id, tip],
  ]) {
    const shown = await runCli(lab.home, ['backlog', 'show', id], {}, lab.repo);
    const item = JSON.parse(shown.stdout);
    assert.equal(item.state, 'done', `${id} reads done`);
    assert.equal(item.landed_sha, sha);
  }
  // a start reopens the work
  const restarted = lab.store.start(parked.id, { branch: 'feat/w', repo: 'acme/widgets' });
  assert.equal(restarted.state, 'started', 'a start reopens the work');
  assert.equal(restarted.landed_at, null);
});

test('the CLI reports a landed then dropped card as dropped, and the open list leaves out a card that landed with no start', async () => {
  const lab = world();
  const unstarted = lab.store.add({ title: 'Landed, never started', repo: 'acme/widgets' });
  lab.store.done(unstarted.id, { sha: 'abc1234' });
  const gone = lab.store.add({ title: 'Landed then dropped', repo: 'acme/widgets' });
  lab.store.done(gone.id, { sha: 'abc1234' });
  lab.store.drop(gone.id);
  const open = lab.store.add({ title: 'Still open', repo: 'acme/widgets' });
  const cli = async (...args: string[]) => (await runCli(lab.home, args, {}, lab.repo)).stdout;
  assert.equal(JSON.parse(await cli('backlog', 'show', gone.id)).state, 'dropped');
  assert.equal(JSON.parse(await cli('backlog', 'show', unstarted.id)).state, 'done');
  const listed = JSON.parse(await cli('backlog', 'list', '--json'));
  assert.deepEqual(
    listed.map((one: { id: string; state: string }) => [one.id, one.state]),
    [[open.id, 'open']],
  );
  const all = JSON.parse(await cli('backlog', 'list', '--all', '--json'));
  assert.deepEqual(
    all.map((one: { id: string; state: string }) => [one.id, one.state]),
    [
      [unstarted.id, 'done'],
      [gone.id, 'dropped'],
      [open.id, 'open'],
    ],
  );
  assert.match(await cli('backlog', 'list', '--all'), new RegExp(`${gone.id}\tdropped\t`));
  assert.doesNotMatch(await cli('backlog', 'list'), new RegExp(unstarted.id));
});

test('deploy-local.sh marks cards through backlog land, not a branch name', () => {
  const script = readFileSync(
    new URL('../../../../scripts/deploy-local.sh', import.meta.url),
    'utf8',
  );
  assert.match(script, /backlog land /);
  assert.doesNotMatch(script, /done --branch/);
  assert.doesNotMatch(script, /--branch "\$name"/);
});

test('a run moved to another card (drop --into) carries its commit to the new card, a finish that named the old card or not', () => {
  const lab = world();
  lab.branch('feat/m');
  const tip = lab.edit(3, 'm change');
  lab.run('ou-named', 'ic_oldnamed0001', tip);
  lab.run('ou-bare', 'ic_oldbare00002', tip, { named: false });
  for (const [name, target] of [
    ['ou-named', 'bl_targetnamed01'],
    ['ou-bare', 'bl_targetbare001'],
  ]) {
    const run = lab.registry.agents().find((one) => one.name === name);
    assert.ok(run);
    lab.registry.setCard(run, target);
  }
  const tips = recordedTips(lab.registry.events());
  assert.equal(tips.get('bl_targetnamed01'), tip);
  assert.equal(tips.get('bl_targetbare001'), tip);
  assert.equal(tips.has('ic_oldnamed0001'), false);
  assert.equal(tips.has('ic_oldbare00002'), false);
});

test('landing a card finishes its runs parked in review with "landed at <sha>"', async () => {
  const lab = world();
  const item = lab.store.add({ title: 'Story parked', repo: 'acme/widgets' });
  lab.branch('feat/p');
  const tip = lab.edit(3, 'p change');
  lab.run('ou-auth', item.id, tip);
  lab.registry.start({
    name: 'ou-tell',
    sid: SID,
    kind: 'storyteller',
    task: 'tell',
    card: item.id,
  });
  lab.registry.state('ou-tell', { sid: SID, state: 'review', outcome: 'story ready' });
  const real = await runCli(
    lab.home,
    ['backlog', 'land', '--from', lab.base, '--to', tip, '--by', 'deploy-local'],
    {},
    lab.repo,
  );
  assert.match(real.stdout, new RegExp(`${item.id} done at ${tip}`));
  const teller = lab.registry.agents().find((one) => one.name === 'ou-tell');
  assert.equal(teller?.state, 'done');
  assert.equal(teller?.outcome, `landed at ${tip}`);
});

test('landing writes the ledger line `agent finish` writes for a parked run', async () => {
  const lab = world();
  const ledger = path.join(lab.home, 'ledger.md');
  writeFileSync(path.join(lab.home, 'config.json'), JSON.stringify({ board_ledger_file: ledger }));
  const item = lab.store.add({ title: 'Story parked', repo: 'acme/widgets' });
  lab.branch('feat/l');
  const tip = lab.edit(3, 'l change');
  lab.registry.start({
    name: 'ou-tell',
    sid: SID,
    kind: 'storyteller',
    task: 'tell',
    card: item.id,
  });
  lab.registry.state('ou-tell', { sid: SID, state: 'review', outcome: 'story ready' });
  await runCli(lab.home, ['backlog', 'done', item.id, '--sha', tip], {}, lab.repo);
  assert.match(readFileSync(ledger, 'utf8'), new RegExp(`ou-tell.*landed at ${tip}`));
});

test('a run that will not finish does not stop the card landing', async () => {
  const lab = world();
  const item = lab.store.add({ title: 'Story parked', repo: 'acme/widgets' });
  lab.branch('feat/f');
  const tip = lab.edit(3, 'f change');
  for (const name of ['ou-tell-a', 'ou-tell-b']) {
    lab.registry.start({ name, sid: SID, kind: 'storyteller', task: 'tell', card: item.id });
    lab.registry.state(name, { sid: SID, state: 'review', outcome: 'story ready' });
  }
  // the runs file turns read-only: every finish throws at its write, the backlog file is untouched
  chmodSync(path.join(lab.home, 'agents.jsonl'), 0o444);
  const real = await runCli(lab.home, ['backlog', 'done', item.id, '--sha', tip], {}, lab.repo);
  assert.equal(real.code, 0);
  assert.equal(lab.store.items().find((one) => one.id === item.id)?.landed_sha, tip);
  assert.match(real.stderr, /could not finish ou-tell-a/);
  assert.match(real.stderr, /could not finish ou-tell-b/);
});

/** a card with a branch and a recorded tip that an amend then replaced: the branch is at the amended commit */
function amended(lab: ReturnType<typeof world>, repo = 'acme/widgets') {
  const item = lab.store.add({ title: 'Build amend', repo });
  lab.store.start(item.id, { branch: 'feat/amend', repo });
  lab.branch('feat/amend');
  const tip = lab.edit(3, 'first try');
  lab.run('ou-amend', item.id, tip);
  lab.edit(4, 'amended'); // the hand-back named `tip`; this is what the branch holds now
  git(lab.repo, 'reset', '-q', '--soft', 'HEAD~2');
  git(lab.repo, 'commit', '-q', '-m', 'amended work');
  const now = git(lab.repo, 'rev-parse', 'HEAD');
  return { item, tip, now };
}

test('a branch amended after handback --commit lands at the amended tip, read from git at deploy', () => {
  const lab = world();
  const { item, tip, now } = amended(lab);
  assert.notEqual(now, tip);
  const found = lab.land(lab.store, lab.base, now);
  assert.deepEqual(
    found.landed.map((one) => [one.item.id, one.sha]),
    [[item.id, now]],
  );
});

test('an amended branch whose tip is not in the deploy stays open, naming the recorded tip', () => {
  const lab = world();
  const { item } = amended(lab);
  lab.branch('main');
  const other = lab.edit(20, 'other change');
  const found = lab.land(lab.store, lab.base, other);
  assert.deepEqual(found.landed, []);
  assert.equal(found.open[0].item.id, item.id);
  assert.match(found.open[0].why, /not in this deploy/);
});

test('the branch fallback needs the card’s repo and a recorded tip', () => {
  const other = world();
  const elsewhere = amended(other, 'acme/other');
  assert.deepEqual(other.land(other.store, other.base, elsewhere.now).landed, []);
  const lab = world();
  const item = lab.store.add({ title: 'No hand-back', repo: 'acme/widgets' });
  lab.store.start(item.id, { branch: 'feat/none', repo: 'acme/widgets' });
  lab.branch('feat/none');
  const head = lab.edit(3, 'work with no recorded tip');
  assert.deepEqual(lab.land(lab.store, lab.base, head).landed, []);
});

test('a card stacked on another, its branch reset onto the other card’s commit, does not land when that commit deploys', () => {
  const lab = world();
  const below = lab.store.add({ title: 'Build A', repo: 'acme/widgets' });
  lab.store.start(below.id, { branch: 'feat/a', repo: 'acme/widgets' });
  lab.branch('feat/a');
  const aTip = lab.edit(3, 'a change');
  lab.run('ou-a', below.id, aTip);
  const above = lab.store.add({ title: 'Build B', repo: 'acme/widgets' });
  lab.store.start(above.id, { branch: 'feat/b', repo: 'acme/widgets' });
  lab.branch('feat/b');
  const bTip = lab.edit(5, 'b change');
  lab.run('ou-b', above.id, bTip);
  lab.branch('feat/b', aTip); // restarted on the card below, before its next commit
  const found = lab.land(lab.store, lab.base, aTip);
  assert.deepEqual(
    found.landed.map((one) => one.item.id),
    [below.id],
  );
});

test('a branch that went back to an ancestor of the recorded tip is not an amend', () => {
  const lab = world();
  const item = lab.store.add({ title: 'Build back', repo: 'acme/widgets' });
  lab.store.start(item.id, { branch: 'feat/back', repo: 'acme/widgets' });
  lab.branch('feat/back');
  const first = lab.edit(3, 'first');
  const tip = lab.edit(4, 'second');
  lab.run('ou-back', item.id, tip);
  lab.branch('feat/back', first);
  assert.deepEqual(lab.land(lab.store, lab.base, first).landed, []);
});

test('the branch fallback needs the recorded tip to be a commit of this repo, repo set or not', () => {
  const lab = world();
  const item = lab.store.add({ title: 'No repo' });
  lab.store.start(item.id, { branch: 'feat/foreign' });
  lab.branch('feat/foreign');
  const head = lab.edit(3, 'a commit here');
  lab.run('ou-foreign', item.id, 'deadbeefdeadbeef');
  assert.deepEqual(lab.land(lab.store, lab.base, head).landed, []);
});

test('two lock-only commits are not the same change for landing: only the sha or a pick closes the card', () => {
  const lab = world();
  writeFileSync(path.join(lab.repo, 'yarn.lock'), 'lock v1\n');
  git(lab.repo, 'add', '.');
  git(lab.repo, 'commit', '-q', '-m', 'lockfile');
  const from = git(lab.repo, 'rev-parse', 'HEAD');
  const lockOnly = (name: string, lock: string) => {
    lab.branch(name, from);
    writeFileSync(path.join(lab.repo, 'yarn.lock'), lock);
    git(lab.repo, 'commit', '-q', '-am', `lock ${name}`);
    return git(lab.repo, 'rev-parse', 'HEAD');
  };
  const one = lab.store.add({ title: 'Build lock one', repo: 'acme/widgets' });
  const two = lab.store.add({ title: 'Build lock two', repo: 'acme/widgets' });
  const [tipOne, tipTwo] = [lockOnly('feat/l1', 'lock v2\n'), lockOnly('feat/l2', 'lock v3\n')];
  lab.run('ou-l1', one.id, tipOne);
  lab.run('ou-l2', two.id, tipTwo);
  const live = lockOnly('live', 'lock v4\n');
  assert.deepEqual(lab.land(lab.store, from, live).landed, []);
  const sha = lab.land(lab.store, from, tipOne);
  assert.deepEqual(
    sha.landed.map((found) => found.item.id),
    [one.id],
  );
  assert.deepEqual(
    lab.land(lab.store, from, live, [tipTwo]).landed.map((found) => found.item.id),
    [two.id],
  );
});

test('a rebase that regenerated the lockfile lands by the same change', () => {
  const lab = world();
  writeFileSync(path.join(lab.repo, 'yarn.lock'), 'lock v1\n');
  git(lab.repo, 'add', '.');
  git(lab.repo, 'commit', '-q', '-m', 'lockfile');
  const from = git(lab.repo, 'rev-parse', 'HEAD');
  const item = lab.store.add({ title: 'Build lock', repo: 'acme/widgets' });
  const make = (name: string, lock: string) => {
    lab.branch(name, from);
    writeFileSync(path.join(lab.repo, 'yarn.lock'), lock);
    return lab.edit(3, 'lock change');
  };
  const tip = make('feat/lock', 'lock v2\n');
  lab.run('ou-lock', item.id, tip);
  const regenerated = make('live', 'lock v3 after the rebase\n');
  const found = lab.land(lab.store, from, regenerated);
  assert.deepEqual(
    found.landed.map((one) => one.sha),
    [regenerated],
  );
});

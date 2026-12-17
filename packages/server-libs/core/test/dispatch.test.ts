import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { dispatchRun, finishRun } from '../src/features/runs/service.ts';

/*
 * dispatchRun: start the run and render the brief, in one call. The run is what takes the card (no claim row is written), and
 * the registry's own refusals (a second open author, a critic with no branch) are not copied: a refused start writes nothing.
 */

const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;

function world(
  branch: string | null = 'feat-x',
  note: string | null = 'Do the thing.\nSecond line.',
) {
  const home = tmp('dispatch-home');
  const fixture = worktreeFixture();
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A card', note, repo: 'acme/widgets' });
  if (branch) {
    store.start(item.id, { branch, repo: 'acme/widgets' });
  }
  const dispatch = (over: Partial<Parameters<typeof dispatchRun>[1]> = {}) =>
    dispatchRun(home, {
      card: item.id,
      role: 'author',
      cwd: fixture.main,
      session: SESSION,
      check: 'yarn test passes',
      task: 'build it',
      ...over,
    });
  return {
    home,
    fixture,
    store,
    card: item.id,
    dispatch,
    agents: () => new AgentRegistry(home).agents(),
  };
}
/** The backlog file as written: a dispatch appends no claim row, and a refused one appends nothing. */
const backlogText = (ctx: ReturnType<typeof world>) => readFileSync(ctx.store.file, 'utf8');
const claimRows = (ctx: ReturnType<typeof world>) =>
  backlogText(ctx)
    .split('\n')
    .filter((line) => line.includes('"op":"claim"'));
const refused = (promise: Promise<unknown>, pattern: RegExp) =>
  assert.rejects(promise, (err: Error) => pattern.test(err.message));

test('an author starts its run on the card, writes no claim and prints a brief naming both', async () => {
  const ctx = world();
  const done = await ctx.dispatch();
  assert.equal(done.name, 'feat-x');
  assert.equal(done.subagentType, 'once-upon-author');
  assert.deepEqual(claimRows(ctx), []);
  const [run] = ctx.agents();
  assert.equal(run.name, 'feat-x');
  assert.equal(run.card, ctx.card);
  assert.equal(run.branch, 'feat-x');
  assert.equal(run.role, 'author');
  assert.equal(run.cwd, ctx.fixture.main);
  assert.match(done.prompt, /Card .*: A card\./);
  assert.match(done.prompt, /Success check \(work until it passes\): yarn test passes/);
  assert.match(done.prompt, /Do the thing\.\nSecond line\./, 'the card note is verbatim');
  assert.ok(done.prompt.includes(path.join(ctx.fixture.trees, 'feat-x')), 'the worktree path');
  assert.ok(
    done.prompt.includes(path.join(ctx.fixture.trees, 'feat-x.notes.md')),
    'the notes file',
  );
});

test('a card an agent made and nobody listed is dispatched to by its id, with no adopt first', async () => {
  const ctx = world();
  const stored = ctx.store.add({ title: 'Agent card', repo: 'acme/widgets', source: 'agent' });
  ctx.store.start(stored.id, { branch: 'feat-agent', repo: 'acme/widgets' });
  const done = await ctx.dispatch({ card: stored.id });
  assert.equal(done.name, 'feat-agent');
  assert.equal(ctx.agents()[0].card, stored.id);
  assert.equal(ctx.store.items().find((one) => one.id === stored.id)?.source, 'agent');
});

test('a preflight refusal writes nothing: no card, a dropped or landed card, an on hold card for an author, an unknown role, no success check', async () => {
  const ctx = world();
  await refused(ctx.dispatch({ card: 'bl_nothere1' }), /no backlog item/);
  await refused(ctx.dispatch({ role: 'boss' as 'author' }), /the role must be one of/);
  await refused(ctx.dispatch({ check: undefined }), /success check/);
  ctx.store.hold(ctx.card, true);
  await refused(ctx.dispatch(), new RegExp(`on hold.*backlog hold ${ctx.card} --off`));
  ctx.store.hold(ctx.card, false);
  ctx.store.done(ctx.card, {});
  await refused(ctx.dispatch(), /landed|done/);
  const dropped = world();
  dropped.store.drop(dropped.card);
  await refused(dropped.dispatch(), /dropped/);
  for (const one of [ctx, dropped]) {
    assert.deepEqual(one.agents(), []);
  }
  assert.deepEqual(claimRows(ctx), []);
  assert.deepEqual(claimRows(dropped), []);
});

test('a card with no branch needs --branch, which stamps the card; a critic with no branch is refused before any write', async () => {
  const ctx = world(null);
  await refused(ctx.dispatch(), /no branch.*--branch/);
  await refused(ctx.dispatch({ role: 'critic' }), /no branch.*--branch/);
  assert.deepEqual(ctx.agents(), []);
  await ctx.dispatch({ branch: 'feat-y' });
  assert.equal(ctx.store.items().find((one) => one.id === ctx.card)?.branch, 'feat-y');
  assert.equal(ctx.agents()[0].name, 'feat-y');
});

test('a second dispatch while the first author runs is refused naming it, writes nothing, and may go once that run is finished', async () => {
  const ctx = world();
  await ctx.dispatch({ name: 'first-author' });
  const before = backlogText(ctx);
  const agentsBefore = ctx.agents();
  await refused(
    ctx.dispatch({ name: 'second-author' }),
    /already has an open author run \(\w+:first-author\).*once-upon handback first-author/,
  );
  assert.equal(backlogText(ctx), before, 'the refusal left backlog.jsonl byte-equal');
  assert.deepEqual(ctx.agents(), agentsBefore);
  finishRun(ctx.home, 'first-author', { sid: SID });
  await ctx.dispatch({ name: 'second-author' });
  assert.deepEqual(
    ctx.agents().map((one) => one.name),
    ['first-author', 'second-author'],
  );
});

test('two dispatches of one card at once leave one open author', async () => {
  const ctx = world();
  const outcomes = await Promise.allSettled([
    ctx.dispatch({ name: 'one' }),
    ctx.dispatch({ name: 'two' }),
  ]);
  assert.equal(outcomes.filter((one) => one.status === 'fulfilled').length, 1);
  assert.equal(ctx.agents().length, 1);
});

test('an author parked at a question or a story review does not block the next dispatch (only a running one does)', async () => {
  const ctx = world();
  await ctx.dispatch({ name: 'first-author' });
  new AgentRegistry(ctx.home).state('first-author', {
    sid: SID,
    state: 'review',
    outcome: 'story ready',
  });
  await ctx.dispatch({ name: 'second-author' });
  assert.equal(ctx.agents().length, 2);
});

test('a second open author under another name is the registry’s refusal, and nothing is written for it', async () => {
  const ctx = world();
  new AgentRegistry(ctx.home).start({
    name: 'hand-started',
    sid: SID,
    kind: 'author',
    task: 't',
    branch: 'feat-x',
    card: ctx.card,
    cwd: ctx.fixture.main,
    role: 'author',
  });
  const before = backlogText(ctx);
  await refused(ctx.dispatch({ name: 'other-author' }), /already has an open author/);
  await refused(ctx.dispatch({ name: 'other-author' }), /once-upon handback hand-started/);
  assert.equal(backlogText(ctx), before);
  // the same name started again (a restart of the one open run) is not a second author
  finishRun(ctx.home, 'hand-started', { sid: SID });
  await ctx.dispatch({ name: 'other-author' });
  await ctx.dispatch({ name: 'other-author' });
});

test('a fixer starts under fix-<branch> after the author finished, and the card is linked to its worktree', async () => {
  const ctx = world('feat-x');
  ctx.fixture.add('feat-x');
  await ctx.dispatch();
  finishRun(ctx.home, 'feat-x', { sid: SID });
  const fixer = await ctx.dispatch({
    role: 'fixer',
    findingsFrom: '/tmp/findings.md',
    check: 'tests pass',
  });
  assert.equal(fixer.name, 'fix-feat-x');
  assert.deepEqual(claimRows(ctx), []);
  assert.equal(
    ctx.store.items().find((one) => one.id === ctx.card)?.worktree,
    path.join(ctx.fixture.trees, 'feat-x'),
  );
  const run = ctx.agents().find((one) => one.name === 'fix-feat-x');
  assert.equal(run?.role, 'fixer');
  assert.match(fixer.prompt, /\/tmp\/findings\.md/);
  assert.match(fixer.prompt, /Amend the branch’s one commit, never add a second/);
});

test('a branch with a slash names its run and worktree with a dash', async () => {
  const ctx = world('feat/x');
  const done = await ctx.dispatch();
  assert.equal(done.name, 'feat-x');
  assert.ok(done.prompt.includes(path.join(ctx.fixture.trees, 'feat-x')));
  assert.match(done.prompt, /git worktree add -b feat\/x /);
});

test('--from-notes is the fresh build author: <branch>-build, with the notes path in its brief', async () => {
  const ctx = world();
  const planner = await ctx.dispatch({ plan: true, check: undefined });
  assert.match(planner.prompt, /handback feat-x --sid abcdef01 --plan/);
  assert.match(planner.prompt, /Beats \(M=2\)/);
  finishRun(ctx.home, 'feat-x', { sid: SID });
  const notes = path.join(ctx.fixture.trees, 'feat-x.notes.md');
  const build = await ctx.dispatch({ fromNotes: notes });
  assert.equal(build.name, 'feat-x-build');
  assert.ok(build.prompt.includes(`Build from ${notes}`));
  assert.match(build.prompt, /Plan check/);
});

test('a plan and --from-notes together are refused', async () => {
  const ctx = world();
  await refused(
    ctx.dispatch({ plan: true, fromNotes: '/x.md' }),
    /plan.*from-notes|from-notes.*plan/,
  );
  assert.deepEqual(ctx.agents(), []);
});

test('a helper starts a run; a critic names its findings file and finishes with --findings', async () => {
  const ctx = world();
  ctx.fixture.add('feat-x');
  const helper = await ctx.dispatch({ role: 'helper', check: undefined, task: 'check the plan' });
  assert.equal(helper.name, 'check-feat-x');
  assert.equal(helper.subagentType, 'once-upon-helper');
  const critic = await ctx.dispatch({ role: 'critic', check: undefined, task: undefined });
  assert.equal(critic.name, 'review-feat-x');
  assert.equal(critic.model, 'opus');
  assert.match(critic.prompt, /handback review-feat-x --sid abcdef01 --findings <N>/);
  assert.match(critic.prompt, /\/reviews\/\d{4}-\d{2}-\d{2}-feat-x-agent-review\.md/);
  assert.match(critic.prompt, /git diff main\.\.\.HEAD/);
});

test('fan-out chapter writers and the finisher register as storyteller runs and print their own briefs', async () => {
  const ctx = world();
  const dir = '/tmp/story-dir';
  const writer = await ctx.dispatch({ role: 'writer', key: 'k1', dir, check: undefined });
  assert.equal(writer.name, 'fw-feat-x-k1');
  assert.equal(writer.subagentType, 'once-upon-helper');
  assert.equal(ctx.agents().find((one) => one.name === 'fw-feat-x-k1')?.role, 'storyteller');
  assert.ok(writer.prompt.includes(`${dir}/fragments/k1.json`));
  finishRun(ctx.home, 'fw-feat-x-k1', { sid: SID, state: 'done' });
  const finisher = await ctx.dispatch({
    role: 'finisher',
    story: 'story-1',
    dir,
    failed: 'k2',
    check: undefined,
  });
  assert.equal(finisher.name, 'finish-feat-x');
  assert.equal(finisher.subagentType, 'once-upon-storyteller');
  assert.match(finisher.prompt, /Finish a fanned-out story/);
  assert.match(finisher.prompt, /k2/);
});

test('the storyteller brief carries Fan-out: yes only when asked', async () => {
  const ctx = world();
  ctx.fixture.add('feat-x');
  const plain = await ctx.dispatch({ role: 'storyteller', check: undefined });
  assert.equal(plain.name, 'story-feat-x');
  assert.doesNotMatch(plain.prompt, /Fan-out: yes/);
  finishRun(ctx.home, 'story-feat-x', { sid: SID });
  const fan = await ctx.dispatch({ role: 'storyteller', fanOut: true, check: undefined });
  assert.match(fan.prompt, /^Fan-out: yes$/m);
});

test('a storyteller brief names pr-draft for a PR repo and not for one whose settings skip review', async () => {
  const ctx = world();
  ctx.fixture.add('feat-x');
  const pr = await ctx.dispatch({ role: 'storyteller', check: undefined });
  assert.match(pr.prompt, /once-upon pr-draft/);
  finishRun(ctx.home, 'story-feat-x', { sid: SID });
  writeFileSync(
    path.join(ctx.home, 'config.json'),
    JSON.stringify({ repos: { 'acme/widgets': { skips_review: true } } }),
  );
  const skip = await ctx.dispatch({ role: 'storyteller', check: undefined });
  assert.doesNotMatch(skip.prompt, /pr-draft/);
});

test('<home>/editor/brief-extra.md never switches the type: a lean launch leaves it out, only --general appends it', async () => {
  const ctx = world();
  mkdirSync(path.join(ctx.home, 'editor'), { recursive: true });
  writeFileSync(
    path.join(ctx.home, 'editor', 'brief-extra.md'),
    'Forward results to the relay by SendMessage.\n',
  );
  const lean = await ctx.dispatch({ role: 'helper', check: undefined, task: 'x' });
  assert.equal(lean.subagentType, 'once-upon-helper');
  assert.doesNotMatch(lean.prompt, /Forward results to the relay/);
  assert.doesNotMatch(lean.prompt, /Standing rules/);
  finishRun(ctx.home, 'check-feat-x', { sid: SID });
  const general = await ctx.dispatch({
    role: 'helper',
    check: undefined,
    task: 'x',
    general: true,
  });
  assert.equal(general.subagentType, 'general-purpose');
  assert.ok(general.prompt.trimEnd().endsWith('Forward results to the relay by SendMessage.'));
});

test('a worktree that is gone refuses a fixer and says so, writing nothing', async () => {
  const ctx = world('feat-x');
  const before = backlogText(ctx);
  await refused(ctx.dispatch({ role: 'fixer', check: 'ok' }), /worktree/);
  assert.equal(backlogText(ctx), before);
  assert.deepEqual(ctx.agents(), []);
});

test('a fixer whose worktree was removed gets it back at the recorded path, on the recorded branch', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  assert.ok(!existsSync(dir));
  const fixer = await ctx.dispatch({ role: 'fixer', check: 'ok' });
  assert.ok(existsSync(dir), 'recreated');
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feat-x');
  assert.ok(fixer.prompt.includes(dir));
});

test('a critic whose worktree was removed gets it back too', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  await ctx.dispatch({ role: 'critic', check: undefined, task: 'review' });
  assert.ok(existsSync(dir), 'recreated');
});

test('a card with no recorded branch is refused a recreated worktree and nothing is made', async () => {
  const ctx = world(null);
  const before = backlogText(ctx);
  await refused(
    ctx.dispatch({ role: 'fixer', check: 'ok', branch: 'feat-typed' }),
    /no recorded branch/,
  );
  assert.ok(!existsSync(path.join(ctx.fixture.trees, 'feat-typed')));
  assert.equal(backlogText(ctx), before);
});

test('a recorded branch that is deleted locally is refused, nothing is fetched or made', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  git(ctx.fixture.main, 'branch', '-D', 'feat-x');
  await refused(ctx.dispatch({ role: 'fixer', check: 'ok' }), /not a local branch/);
  assert.ok(!existsSync(dir));
  assert.deepEqual(ctx.agents(), []);
});

test('a recorded branch that differs from the one dispatch names for the path is refused, nothing is made', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  ctx.store.attach(ctx.card, { repo: 'acme/widgets', branch: 'feat-other' });
  git(ctx.fixture.main, 'branch', 'feat-other');
  await refused(
    ctx.dispatch({ role: 'critic', check: undefined, task: 'review' }),
    /feat-other is not feat-x/,
  );
  assert.ok(!existsSync(dir));
  assert.ok(!existsSync(path.join(ctx.fixture.trees, 'feat-other')));
});

test('an attach to another repo than the card is refused, nothing is made', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  ctx.store.attach(ctx.card, { repo: 'acme/other', branch: 'feat-x' });
  await refused(ctx.dispatch({ role: 'fixer', check: 'ok' }), /attached to acme\/other/);
  assert.ok(!existsSync(dir));
});

test('a worktree folder deleted without git worktree remove is forgotten and recreated', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  rmSync(dir, { recursive: true });
  const fixer = await ctx.dispatch({ role: 'fixer', check: 'ok' });
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feat-x');
  assert.ok(fixer.prompt.includes(dir));
});

test('a branch checked out elsewhere refuses the recreate of a recorded path and names where git found it', async () => {
  const ctx = world('feat-x');
  const dir = ctx.fixture.add('feat-x');
  ctx.store.link(ctx.card, { worktree: dir });
  git(ctx.fixture.main, 'worktree', 'remove', dir);
  const elsewhere = path.join(ctx.fixture.trees, 'somewhere-else');
  git(ctx.fixture.main, 'worktree', 'add', '-q', elsewhere, 'feat-x');
  await refused(
    ctx.dispatch({ role: 'critic', check: undefined, task: 'review' }),
    /checked out at .*somewhere-else/,
  );
  assert.ok(!existsSync(dir));
});

test('a card with no recorded path runs where git has its branch checked out, the main checkout included', async () => {
  const ctx = world('feat-in-main');
  git(ctx.fixture.main, 'checkout', '-q', '-b', 'feat-in-main');
  const critic = await ctx.dispatch({ role: 'critic', check: undefined, task: 'review' });
  assert.ok(critic.prompt.includes(`Checkout: ${ctx.fixture.main}`), 'the main checkout');
  const story = await ctx.dispatch({ role: 'storyteller', check: undefined, task: 'story' });
  assert.ok(story.prompt.includes(ctx.fixture.main));
  assert.ok(!existsSync(path.join(ctx.fixture.trees, 'feat-in-main')), 'no worktree was made');
});

test('a fixer on a card with no recorded path works where git has the branch and does not store the main checkout', async () => {
  const ctx = world('feat-in-main');
  git(ctx.fixture.main, 'checkout', '-q', '-b', 'feat-in-main');
  const fixer = await ctx.dispatch({ role: 'fixer', check: 'ok' });
  assert.ok(fixer.prompt.includes(ctx.fixture.main));
  assert.equal(ctx.store.items().find((one) => one.id === ctx.card)?.worktree, null);
});

test('a card with no recorded path and no checkout of its branch still takes the convention path', async () => {
  const ctx = world('feat-x');
  git(ctx.fixture.main, 'branch', 'feat-x');
  await ctx.dispatch({ role: 'critic', check: undefined, task: 'review' });
  assert.ok(existsSync(path.join(ctx.fixture.trees, 'feat-x')), 'made at the convention path');
});

test('a general-purpose launch (--general) carries the role’s standing rules in its prompt; a lean type does not', async () => {
  const ctx = world();
  const lean = await ctx.dispatch({ role: 'helper', check: undefined, task: 'x' });
  assert.equal(lean.subagentType, 'once-upon-helper');
  assert.doesNotMatch(lean.prompt, /Standing rules/);
  finishRun(ctx.home, 'check-feat-x', { sid: SID });
  const general = await ctx.dispatch({
    role: 'helper',
    check: undefined,
    task: 'x',
    general: true,
  });
  assert.equal(general.subagentType, 'general-purpose');
  assert.match(general.prompt, /Standing rules/);
  assert.match(general.prompt, /Never `git stash`/);
  assert.match(general.prompt, /timeout 30/);
  assert.doesNotMatch(
    general.prompt,
    /^name: once-upon-helper$/m,
    'the frontmatter is not in the prompt',
  );
  finishRun(ctx.home, 'check-feat-x', { sid: SID });
  mkdirSync(path.join(ctx.home, 'editor'), { recursive: true });
  writeFileSync(path.join(ctx.home, 'editor', 'brief-extra.md'), 'Forward results.\n');
  const author = await ctx.dispatch({ general: true });
  assert.equal(author.subagentType, 'general-purpose');
  assert.match(author.prompt, /100 tool calls/);
  assert.ok(author.prompt.trimEnd().endsWith('Forward results.'), 'the extra stays last');
});

test("run from a non-git folder, a card whose repo is in checkouts.json gets that checkout's worktree and notes paths", async () => {
  const ctx = world();
  writeFileSync(
    path.join(ctx.home, 'checkouts.json'),
    JSON.stringify({ 'acme/widgets': ctx.fixture.main }),
  );
  const out = await ctx.dispatch({ cwd: tmp('not-a-checkout') });
  const trees = path.join(
    path.dirname(ctx.fixture.main),
    `${path.basename(ctx.fixture.main)}-worktrees`,
  );
  assert.ok(out.prompt.includes(path.join(trees, 'feat-x')));
  assert.ok(out.prompt.includes(path.join(trees, 'feat-x.notes.md')));
});

test('a card whose repo has no known checkout is refused when run from a non-git folder', async () => {
  const ctx = world();
  await refused(
    ctx.dispatch({ cwd: tmp('not-a-checkout') }),
    /no checkout known for acme\/widgets/,
  );
  assert.equal(ctx.agents().length, 0);
});

const ADO = 'https://dev.azure.com/everfi-dev/Platform/_git/dashifi';
const treesOf = (main: string) => path.join(path.dirname(main), `${path.basename(main)}-worktrees`);

test("run from an Azure DevOps checkout, a card of another repo gets that repo's checkout, not the cwd's", async () => {
  const ctx = world();
  const ado = worktreeFixture('dashifi', ADO);
  writeFileSync(
    path.join(ctx.home, 'checkouts.json'),
    JSON.stringify({ 'acme/widgets': ctx.fixture.main }),
  );
  const out = await ctx.dispatch({ cwd: ado.main });
  assert.ok(out.prompt.includes(path.join(treesOf(ctx.fixture.main), 'feat-x')));
  assert.ok(!out.prompt.includes(treesOf(ado.main)));
});

test('run from an Azure DevOps checkout, a card of that repo keeps it (https and ssh remotes)', async () => {
  for (const remote of [ADO, 'git@ssh.dev.azure.com:v3/everfi-dev/Platform/dashifi']) {
    const ctx = world();
    const ado = worktreeFixture('dashifi', remote);
    const card = ctx.store.add({ title: 'ADO card', repo: 'Platform/dashifi' });
    ctx.store.start(card.id, { branch: 'feat-ado', repo: 'Platform/dashifi' });
    const out = await ctx.dispatch({ card: card.id, cwd: ado.main });
    assert.ok(out.prompt.includes(path.join(treesOf(ado.main), 'feat-ado')));
  }
});

test('a cwd checkout with no origin is not taken for the card: its repo comes from checkouts.json, else it is refused', async () => {
  const ctx = world();
  const bare = worktreeFixture('bare');
  git(bare.main, 'remote', 'remove', 'origin');
  await refused(ctx.dispatch({ cwd: bare.main }), /no checkout known for acme\/widgets/);
  writeFileSync(
    path.join(ctx.home, 'checkouts.json'),
    JSON.stringify({ 'acme/widgets': ctx.fixture.main }),
  );
  const out = await ctx.dispatch({ cwd: bare.main });
  assert.ok(out.prompt.includes(path.join(treesOf(ctx.fixture.main), 'feat-x')));
  assert.equal(ctx.agents().length, 1);
});

test('a card or task that names UI work gets the screenshot step, any other does not, and --look forces it', async () => {
  const plain = await world('feat-a').dispatch();
  assert.ok(!plain.prompt.includes('Look at the page'), 'a non-UI card has no screenshot line');
  const task = await world('feat-b').dispatch({ task: 'fix the clipped banner on the board' });
  assert.match(task.prompt, /Look at the page: .*--lane browser/, 'the task names UI work');
  const forced = await world('feat-c').dispatch({ look: true });
  assert.match(forced.prompt, /Look at the page/);
  const planOnly = await world('feat-d').dispatch({ plan: true, look: true, check: null });
  assert.ok(!planOnly.prompt.includes('Look at the page'), 'a plan writes no code to look at');
});

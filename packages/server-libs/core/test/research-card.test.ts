import { test } from 'node:test';
import assert from 'node:assert/strict';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import { dispatchRun, finishRun, handbackRun, startRun } from '../src/features/runs/service.ts';

/*
 * A research card (no code) lands when its research run hands back done, with the outcome kept on the card; failed, stopped, a
 * lookup run on a code card and the sweep never land one.
 */

const SID = 'abcdef01';
const SESSION = `${SID}-1111-4222-8333-444444444444`;

function world() {
  const home = tmp('research-home');
  const fixture = worktreeFixture();
  const store = new BacklogStore(home);
  const item = store.add({ title: 'Look into it', repo: 'acme/widgets' });
  const dispatch = (over: Partial<Parameters<typeof dispatchRun>[1]> = {}) =>
    dispatchRun(home, {
      card: item.id,
      role: 'research',
      cwd: fixture.main,
      session: SESSION,
      task: 'find out',
      out: '/tmp/findings.md',
      ...over,
    });
  const card = () => store.items().find((one) => one.id === item.id)!;
  return { home, store, card, dispatch, id: item.id };
}

test('dispatch --role research marks the card, needs no branch or check, and names the findings file', async () => {
  const ctx = world();
  const done = await ctx.dispatch();
  assert.equal(done.role, 'research');
  assert.equal(done.name, `research-${ctx.id}`);
  assert.match(done.prompt, /Write your findings to \/tmp\/findings\.md/);
  assert.match(done.prompt, /handback research-/);
  assert.equal(ctx.card().research, true);
  const [run] = new AgentRegistry(ctx.home).agents();
  assert.equal(run.kind, 'research');
  assert.equal(run.branch ?? null, null);
});

test('a research card takes no author, fixer, critic or storyteller until the mark is cleared', async () => {
  const ctx = world();
  ctx.store.research(ctx.id, true);
  for (const role of ['author', 'fixer', 'critic', 'storyteller'] as const) {
    await assert.rejects(
      ctx.dispatch({ role, branch: 'feat-x', check: 'ok' }),
      /is a research card/,
    );
  }
  ctx.store.research(ctx.id, false);
  assert.equal(ctx.card().research, false);
});

test('a done hand-back lands a research card and keeps the outcome; the done is the one close', async () => {
  const ctx = world();
  const started = await ctx.dispatch();
  assert.throws(() => handbackRun(ctx.home, started.name, {}), /--outcome/);
  assert.equal(ctx.card().landed_at, null, 'the refused hand-back landed nothing');
  handbackRun(ctx.home, started.name, { outcome: 'notes/research/x.md: it is fine' });
  assert.ok(ctx.card().landed_at);
  assert.equal(ctx.card().landed_outcome, 'notes/research/x.md: it is fine');
  assert.equal(new AgentRegistry(ctx.home).agents()[0].state, 'done');
});

test('agent finish (finishRun) lands it the same way', async () => {
  const ctx = world();
  const started = await ctx.dispatch();
  finishRun(ctx.home, started.name, { outcome: 'findings in a.md' });
  assert.equal(ctx.card().landed_outcome, 'findings in a.md');
});

test('failed and stopped hand-backs leave a research card open', async () => {
  const ctx = world();
  const started = await ctx.dispatch();
  handbackRun(ctx.home, started.name, { state: 'failed', outcome: 'could not read it' });
  assert.equal(ctx.card().landed_at, null);
  const again = await ctx.dispatch({ name: 'research-again' });
  handbackRun(ctx.home, again.name, { state: 'stopped', outcome: 'gave up' });
  assert.equal(ctx.card().landed_at, null);
});

test('a by-hand research run on a card not marked research lands nothing and does not mark it', async () => {
  const ctx = world();
  await startRun(ctx.home, {
    name: 'lookup',
    sid: SID,
    session: SESSION,
    role: 'research',
    task: 'a lookup',
    card: ctx.id,
    cwd: '/tmp',
  });
  handbackRun(ctx.home, 'lookup', { outcome: 'looked' });
  assert.equal(ctx.card().landed_at, null);
  assert.ok(!ctx.card().research, 'a by-hand research run does not mark the card');
});

test('dispatch --role research refuses a code card (a branch or a work run) and says to use helper', async () => {
  const ctx = world();
  ctx.store.start(ctx.id, { branch: 'feat-x', repo: 'acme/widgets' });
  await assert.rejects(ctx.dispatch(), /--role helper/);
  assert.ok(!ctx.card().research, 'the refused dispatch marked nothing');
  const other = ctx.store.add({ title: 'Has a run', repo: 'acme/widgets' });
  await startRun(ctx.home, {
    name: 'author-1',
    sid: SID,
    session: SESSION,
    role: 'author',
    task: 'code',
    card: other.id,
    branch: 'feat-y',
    cwd: '/tmp',
  });
  await assert.rejects(ctx.dispatch({ card: other.id }), /--role helper/);
});

test('an author or fixer start on a research card is refused, by hand and --self', async () => {
  const ctx = world();
  ctx.store.research(ctx.id, true);
  for (const role of ['author', 'fixer']) {
    await assert.rejects(
      startRun(ctx.home, {
        name: `a-${role}`,
        sid: SID,
        session: SESSION,
        role,
        task: 't',
        card: ctx.id,
        cwd: '/tmp',
      }),
      /is a research card/,
    );
  }
  await assert.rejects(
    startRun(ctx.home, {
      name: '',
      self: true,
      session: SESSION,
      role: 'author',
      task: 't',
      card: ctx.id,
      cwd: '/tmp',
    }),
    /is a research card/,
  );
});

test('a long outcome is refused before the card lands, so the run stays open and a retry works', async () => {
  const ctx = world();
  const started = await ctx.dispatch();
  assert.throws(
    () => handbackRun(ctx.home, started.name, { outcome: 'x'.repeat(1001) }),
    /longer than/,
  );
  assert.equal(ctx.card().landed_at, null);
  assert.equal(new AgentRegistry(ctx.home).agents()[0].state, 'running');
  handbackRun(ctx.home, started.name, { outcome: 'short' });
  assert.ok(ctx.card().landed_at);
});

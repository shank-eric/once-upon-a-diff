/**
 * `once-upon dispatch` never prints a run name the agent-side verbs refuse: for a long branch each role's name is trimmed to
 * RUN_NAME_MAX (keeping its prefix and any -build suffix), and the agent's own `beat` and `handback`, run without --sid, take it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runVerb, tmp } from './helpers.ts';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';

const BRANCH = 'feat/unattended-editor-no-listeners';
const EDITOR = { CLAUDE_CODE_SESSION_ID: 'abcdef01-1111-4222-8333-444444444444' };
const AGENT = { CLAUDE_CODE_SESSION_ID: '99999999-1111-4222-8333-444444444444' };

const roles: { args: string[]; prefix: string; suffix: string }[] = [
  { args: ['--role', 'author', '--check', 'tests pass'], prefix: 'feat-', suffix: '' },
  {
    args: ['--role', 'author', '--from-notes', 'plan.notes.md', '--check', 'tests pass'],
    prefix: 'feat-',
    suffix: '-build',
  },
  { args: ['--role', 'critic'], prefix: 'review-', suffix: '' },
  { args: ['--role', 'fixer', '--check', 'tests pass'], prefix: 'fix-', suffix: '' },
  { args: ['--role', 'storyteller'], prefix: 'story-', suffix: '' },
  { args: ['--role', 'helper'], prefix: 'check-', suffix: '' },
];

for (const { args, prefix, suffix } of roles) {
  test(`dispatch ${args.join(' ')} for a long branch prints a name beat and handback accept`, async () => {
    const home = tmp('dispatch-name-home');
    const { main, add } = worktreeFixture();
    add(BRANCH);
    const store = new BacklogStore(home);
    const card = store.add({ title: 'A card', repo: 'acme/widgets' });
    store.start(card.id, { branch: BRANCH, repo: 'acme/widgets' });
    const dispatched = await runVerb(home, ['dispatch', card.id, ...args], EDITOR, main);
    assert.equal(dispatched.code, 0, dispatched.stderr);
    const name = /name=(\S+)/.exec(dispatched.stdout)?.[1] ?? '';
    assert.ok(name.length > 0 && name.length <= RUN_NAME_MAX, `${name} (${name.length})`);
    assert.ok(name.startsWith(prefix) && name.endsWith(suffix), name);
    const beat = await runVerb(home, ['beat', name, '1/6', 'read', 'start'], AGENT, main);
    assert.equal(beat.code, 0, beat.stderr);
    const flags = args.includes('critic') ? ['--findings', '0'] : [];
    const back = await runVerb(
      home,
      ['handback', name, ...flags, '--outcome', 'done'],
      AGENT,
      main,
    );
    assert.doesNotMatch(back.stderr, /longer than/);
  });
}

async function dispatchedName(extra: string[], branch = BRANCH): Promise<string> {
  const home = tmp('dispatch-name-home');
  const { main, add } = worktreeFixture();
  add(branch);
  const store = new BacklogStore(home);
  const card = store.add({ title: 'A card', repo: 'acme/widgets' });
  store.start(card.id, { branch, repo: 'acme/widgets' });
  const out = await runVerb(home, ['dispatch', card.id, ...extra], EDITOR, main);
  assert.equal(out.code, 0, out.stderr);
  const name = /name=(\S+)/.exec(out.stdout)?.[1] ?? '';
  assert.ok(name.length > 0 && name.length <= RUN_NAME_MAX, `${name} (${name.length})`);
  const beat = await runVerb(home, ['beat', name, '1/6', 'read', 'start'], AGENT, main);
  assert.equal(beat.code, 0, beat.stderr);
  const back = await runVerb(home, ['handback', name, '--outcome', 'done'], AGENT, main);
  assert.doesNotMatch(back.stderr, /longer than/);
  return name;
}

test('two long branches sharing their first 40 characters get different names', async () => {
  const first = await dispatchedName(['--role', 'critic']);
  const second = await dispatchedName(['--role', 'critic'], `${BRANCH}-v2`);
  assert.notEqual(first, second);
});

test('a long --name is fitted to RUN_NAME_MAX', async () => {
  await dispatchedName(['--role', 'helper', '--name', `check-${BRANCH.replace('/', '-')}`]);
});

test('a long writer key is fitted to RUN_NAME_MAX', async () => {
  await dispatchedName(['--role', 'writer', '--key', 'k'.repeat(38), '--dir', 'story']);
});

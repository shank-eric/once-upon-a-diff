import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { claimAt, git, localRepo, runCli, tmp, writeJson } from './helpers.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local/index';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';

// `handback` ends a run the way `agent finish` does: only a rebase, a deploy fix or a conflict fix keeps an approved story's approval; any other fixer's start clears it.
const SID = 'abcd1234';

/** An approved story on `feature` (two commits over `base`, `main` at base) with its card, and a fixer started on the card. */
async function approvedCard(opts: { approve?: boolean; cardBranch?: string } = {}) {
  const home = tmp('home');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('sessions') });
  const { repo, base } = localRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(repo, 'branch', 'main', base);
  const chapters = path.join(tmp('ch'), 'chapters.json');
  writeJson(chapters, {
    title: 'Two commits',
    chapters: [
      {
        refs: [],
        title: 'Chapter 1',
        narrative: 'Told.',
        files: ['one.txt', 'lib/two.js', 'gone.txt'],
      },
    ],
  });
  const { id } = createLocalStory({ home, repo, base, head: 'feature', chapters });
  const backlog = new BacklogStore(home);
  const item = backlog.add({ title: 'The work', repo: 'acme/widgets' });
  backlog.start(item.id, { branch: opts.cardBranch ?? 'feature' });
  if (opts.cardBranch) {
    backlog.link(item.id, { story: id });
  }
  claimAt(backlog, item.id, 'ship-author', new Date().toISOString(), SID);
  const cli = (...args: string[]) => runCli(home, args);
  if (opts.approve !== false) {
    const approved = await cli('approve', id);
    assert.equal(approved.code, 0, approved.stderr);
  }
  const first = git(repo, 'rev-parse', 'HEAD');
  const startFixer = async (...flags: string[]) => {
    const started = await cli(
      'agent',
      'start',
      'fix-it',
      '--role',
      'fixer',
      '--card',
      item.id,
      '--task',
      't',
      '--sid',
      SID,
      '--cwd',
      repo,
      ...flags,
    );
    assert.equal(started.code, 0, started.stderr);
    return started;
  };
  return { home, repo, id, first, cli, startFixer };
}

test('a plain fixer’s start clears the approval, so its commit carries nothing', async () => {
  const { home, repo, id, cli, startFixer } = await approvedCard();
  const started = await startFixer();
  assert.match(started.stderr, /approval cleared: new work starts on .* \(approved /);
  assert.equal(readApproval(new StoryStore({ home }), id), null);
  writeFileSync(path.join(repo, 'two.txt'), 'two\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'two');
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.doesNotMatch(back.stdout, /approval carried/);
  assert.equal(readApproval(new StoryStore({ home }), id), null);
});

test('a conflict fix keeps the approval at start and carries it to the commit it made', async () => {
  const { home, repo, id, first, cli, startFixer } = await approvedCard();
  new BacklogStore(home).skipCritic(cardOf(home), true);
  const started = await startFixer('--conflict-fix');
  assert.doesNotMatch(started.stderr, /approval cleared/);
  writeFileSync(path.join(repo, 'two.txt'), 'two\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'two');
  const second = git(repo, 'rev-parse', 'HEAD');
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.match(
    back.stdout,
    /approval carried \(conflict fix fix-it\): 1 files, \+1\/-0 beyond [0-9a-f]{7}, not checked by a critic$/m,
  );
  const carried = readApproval(new StoryStore({ home }), id);
  assert.equal(carried?.head_oid, second);
  assert.equal(carried?.carried?.from, first);
});

test('once the approved commit is on origin (round 1 was pushed), a fixer’s commit is round 2: the approval does not carry', async () => {
  const { home, repo, id, first, cli, startFixer } = await approvedCard();
  // the push moved the tracking ref to the approved head (no test runs a real push)
  git(repo, 'update-ref', 'refs/remotes/origin/feature', first);
  await startFixer('--conflict-fix');
  writeFileSync(path.join(repo, 'two.txt'), 'two\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'two');
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.doesNotMatch(back.stdout, /approval carried/);
  const approval = readApproval(new StoryStore({ home }), id);
  assert.equal(
    approval?.head_oid,
    first,
    'the approval stays on the commit that was approved and pushed',
  );
  assert.equal(approval?.carried, undefined);
});

test('a rebase after the push still carries: the approved commits are the same, on a new base', async () => {
  const { home, repo, id, first, cli, startFixer } = await approvedCard();
  git(repo, 'update-ref', 'refs/remotes/origin/feature', first);
  await startFixer('--rebase');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'main moves');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const tip = git(repo, 'rev-parse', 'HEAD');
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.match(back.stdout, /approval carried/);
  const carried = readApproval(new StoryStore({ home }), id);
  assert.equal(carried?.head_oid, tip);
  assert.equal(carried?.carried?.via, 'rebase');
});

const commitTwo = (repo: string) => {
  writeFileSync(path.join(repo, 'two.txt'), 'two\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'two');
};

test('a fixer’s handback on an unapproved story it left behind says a retell is owed', async () => {
  const { repo, cli, startFixer } = await approvedCard({ approve: false });
  await startFixer();
  commitTwo(repo);
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.match(back.stdout, /retell owed: dispatch bl_\w+ --role storyteller/);
});

test('a carried approval owes no retell', async () => {
  const { repo, cli, startFixer } = await approvedCard();
  await startFixer('--conflict-fix');
  commitTwo(repo);
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.match(back.stdout, /approval carried/);
  assert.doesNotMatch(back.stdout, /retell owed/);
});

test('a pure rebase owes no retell', async () => {
  const { repo, cli, startFixer } = await approvedCard({ approve: false });
  await startFixer();
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'other.txt'), 'other\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'main moves');
  git(repo, 'checkout', '-q', 'feature');
  git(repo, 'rebase', '-q', 'main');
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.equal(back.code, 0, back.stderr);
  assert.doesNotMatch(back.stdout, /retell owed/);
});

test('a card whose branch was renamed still finds its story by the story it holds', async () => {
  const { repo, cli, startFixer } = await approvedCard({ approve: false, cardBranch: 'renamed' });
  await startFixer();
  commitTwo(repo);
  const back = await cli('handback', 'fix-it', '--sid', SID);
  assert.match(back.stdout, /retell owed: dispatch bl_\w+ --role storyteller/);
});

/** `dispatch` on the approved card: whether it prints the clear line, and whether the approval is still there. */
async function dispatched(role: string, ...flags: string[]) {
  const { home, cli, id, repo } = await approvedCard();
  // a fixer works in the card's own worktree: free the branch in the main checkout and add it
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'worktree', 'add', '-q', `${repo}-worktrees/feature`, 'feature');
  const out = await cli(
    'dispatch',
    cardOf(home),
    '--role',
    role,
    '--check',
    'ok',
    '--task',
    't',
    '--sid',
    SID,
    ...flags,
  );
  const cleared = /approval cleared: new work starts on /.test(out.stderr);
  return { out, cleared, kept: readApproval(new StoryStore({ home }), id) !== null };
}
const cardOf = (home: string) => new BacklogStore(home).items()[0].id;

test('dispatch clears the approval for a build author, and not for a plan author', async () => {
  const build = await dispatched('author');
  assert.equal(build.out.code, 0, build.out.stderr);
  assert.ok(build.cleared && !build.kept);
  const plan = await dispatched('author', '--plan');
  assert.equal(plan.out.code, 0, plan.out.stderr);
  assert.ok(!plan.cleared && plan.kept);
});

test('dispatch clears the approval for a plain fixer, and keeps it for --rebase, --deploy-fix and --conflict-fix', async () => {
  const plain = await dispatched('fixer');
  assert.equal(plain.out.code, 0, plain.out.stderr);
  assert.ok(plain.cleared && !plain.kept);
  for (const flag of ['--rebase', '--deploy-fix', '--conflict-fix']) {
    const kept = await dispatched('fixer', flag);
    assert.equal(kept.out.code, 0, kept.out.stderr);
    assert.ok(!kept.cleared && kept.kept, flag);
  }
});

test('dispatch of another role leaves the approval, and a keep flag on a non-fixer is refused without a clear', async () => {
  const helper = await dispatched('helper');
  assert.equal(helper.out.code, 0, helper.out.stderr);
  assert.ok(!helper.cleared && helper.kept);
  const refused = await dispatched('author', '--rebase');
  assert.notEqual(refused.out.code, 0);
  assert.ok(!refused.cleared && refused.kept);
});

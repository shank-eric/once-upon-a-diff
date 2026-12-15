// `once-upon approval carry` by `runVerb`: a temp home and a temp git repo, no spawn. The rule itself is carry-approval.ts's
// `carryApprovalByHand`; this checks the verb's wiring and the outcomes the card names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { git, localRepo } from '@once-upon-a-diff/test-kit/git';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { runVerb, tmp, writeJson } from './helpers.ts';

const commitFile = (repo: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(repo, file), text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
};

/** An approved story on `feature` (told over `base`, a branch name), its home and repo. */
async function approved(base: string, setup?: (repo: string, baseSha: string) => void) {
  const home = tmp('home');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('sessions') });
  const { repo, base: baseSha } = localRepo();
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git(repo, 'branch', 'main', baseSha);
  setup?.(repo, baseSha);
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
  const done = await runVerb(home, ['approve', id]);
  assert.equal(done.code, 0, done.stderr);
  const stories = new StoryStore({ home });
  const reviewOf = () => JSON.stringify(stories.readState(id, 'review.json', null));
  return { home, repo, id, stories, reviewOf, first: git(repo, 'rev-parse', 'feature') };
}

/** The two commits of `feature` (same subjects) rebuilt on `onto` with other code, as a conflict-resolved rebase leaves them. */
function redo(repo: string, onto: string, subjects = ['change one', 'add two']) {
  git(repo, 'checkout', '-q', '-B', 'redo', onto);
  commitFile(repo, 'one.txt', 'a\nB\nc\nd\nresolved\n', subjects[0]);
  const tip = commitFile(repo, 'two.txt', 'two\n', subjects[1]);
  git(repo, 'checkout', '-q', '-B', 'feature', tip);
  git(repo, 'branch', '-q', '-D', 'redo');
  return tip;
}

test('an approval on a story rebased onto a moved base with the same subjects is carried by hand', async () => {
  const { home, repo, id, stories, first } = await approved('main');
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  const tip = redo(repo, moved);
  // the background check had seen the new tip first
  const before = readApproval(stories, id);
  assert.equal(before?.head_oid, first);
  const ran = await runVerb(home, ['approval', 'carry', '--story', id, '--to', tip]);
  assert.equal(ran.code, 0, ran.stderr);
  assert.match(ran.stdout, /approval carried/);
  const carried = readApproval(stories, id);
  assert.equal(carried?.head_oid, tip);
  assert.equal(carried?.carried?.via, 'manual');
  assert.equal(carried?.carried?.from, first);
  assert.equal(carried?.at, before?.at);
});

test('a stacked child whose parent’s commits changed is carried by hand', async () => {
  const { home, repo, id, stories, first } = await approved('parent', (work, baseSha) => {
    git(work, 'checkout', '-q', '-b', 'parent', baseSha);
    commitFile(work, 'parent.txt', 'p\n', 'parent work');
    const [one, two] = git(work, 'rev-list', '--reverse', `${baseSha}..feature`).split('\n');
    git(work, 'checkout', '-q', '-B', 'feature', 'parent');
    git(work, 'cherry-pick', one, two);
  });
  // the parent was amended and the child rebuilt on it (the parent's branch is still there)
  git(repo, 'checkout', '-q', 'parent');
  git(repo, 'commit', '-q', '--amend', '-m', 'parent work', '--allow-empty');
  const newParent = commitFile(repo, 'parent2.txt', 'p2\n', 'parent follow-up');
  const tip = redo(repo, newParent);
  git(repo, 'checkout', '-q', 'main');
  const ran = await runVerb(home, ['approval', 'carry', '--story', id, '--to', tip]);
  assert.equal(ran.code, 0, ran.stderr);
  const carried = readApproval(stories, id);
  assert.equal(carried?.head_oid, tip);
  assert.equal(carried?.carried?.via, 'manual');
  assert.equal(carried?.carried?.from, first);
});

test('a --to that is not the branch tip, or a tip with an extra code-changing commit, is refused and review.json is unchanged', async () => {
  const { home, repo, id, reviewOf, first } = await approved('main');
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  const tip = redo(repo, moved);
  const before = reviewOf();
  const wrong = await runVerb(home, ['approval', 'carry', '--story', id, '--to', first]);
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.stderr, /not the tip/);
  assert.equal(reviewOf(), before);
  const extra = commitFile(repo, 'extra.txt', 'x\n', 'one more');
  const added = await runVerb(home, ['approval', 'carry', '--story', id, '--to', extra]);
  assert.notEqual(added.code, 0);
  assert.match(added.stderr, /not the approved commits rebased/);
  assert.equal(reviewOf(), before);
  assert.notEqual(extra, tip);
});

test('without --story and --to it prints the usage', async () => {
  const ran = await runVerb(tmp('home'), ['approval', 'carry']);
  assert.notEqual(ran.code, 0);
  assert.match(ran.stderr, /usage: once-upon approval carry/);
});

test('a commit added below the rebased approved commits on the same branch is refused and review.json is unchanged', async () => {
  const { home, repo, id, reviewOf } = await approved('main');
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  git(repo, 'checkout', '-q', '-B', 'redo', moved);
  commitFile(repo, 'unreviewed.txt', 'new code\n', 'unreviewed');
  commitFile(repo, 'one.txt', 'a\nB\nc\nd\nresolved\n', 'change one');
  const tip = commitFile(repo, 'two.txt', 'two\n', 'add two');
  git(repo, 'checkout', '-q', '-B', 'feature', tip);
  git(repo, 'branch', '-q', '-D', 'redo');
  const before = reviewOf();
  const ran = await runVerb(home, ['approval', 'carry', '--story', id, '--to', tip]);
  assert.notEqual(ran.code, 0);
  assert.match(ran.stderr, /not the approved commits rebased/);
  assert.match(ran.stderr, /feature/);
  assert.equal(reviewOf(), before);
});

test('a same-subject commit on top of the rebased approved commits is refused and review.json is unchanged', async () => {
  const { home, repo, id, reviewOf } = await approved('main', (work, baseSha) => {
    git(work, 'checkout', '-q', '-B', 'feature', baseSha);
    git(work, 'rm', '-q', 'gone.txt');
    commitFile(work, 'one.txt', 'a\nB\nc\nd\n', 'wip');
    mkdirSync(path.join(work, 'lib'), { recursive: true });
    commitFile(work, 'lib/two.js', 'two\n', 'wip');
  });
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  redo(repo, moved, ['wip', 'wip']);
  const tip = commitFile(repo, 'extra.txt', 'new code\n', 'wip');
  git(repo, 'checkout', '-q', '-B', 'feature', tip);
  const before = reviewOf();
  const ran = await runVerb(home, ['approval', 'carry', '--story', id, '--to', tip]);
  assert.notEqual(ran.code, 0);
  assert.match(ran.stderr, /not the approved commits rebased/);
  assert.equal(reviewOf(), before);
});

test('a lapsed approval is carried by hand and its lapse is cleared', async () => {
  const { home, repo, id, stories } = await approved('main');
  const record = stories.readState<{ approval: object }>(id, 'review.json', { approval: {} });
  stories.writeState(id, 'review.json', {
    ...record,
    approval: {
      ...record?.approval,
      lapsed: true,
      lapse: { edited: 3, added: 3, from: 'parent' },
    },
  });
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  const tip = redo(repo, moved);
  const ran = await runVerb(home, ['approval', 'carry', '--story', id, '--to', tip]);
  assert.equal(ran.code, 0, ran.stderr);
  const carried = readApproval(stories, id);
  assert.equal(carried?.head_oid, tip);
  assert.equal(carried?.lapsed, undefined);
  assert.equal(carried?.lapse, undefined);
});

/** A session's own run on the story's card (`agent start --self`), a rebase, then `finish --self --commit`: what the approval becomes. */
async function selfRebase(role: string, ...flags: string[]) {
  const { home, repo, id, stories, first } = await approved('main');
  const store = new BacklogStore(home);
  const card = store.add({ title: 'A job', repo: 'acme/widgets' });
  store.start(card.id, { branch: 'feature', repo: 'acme/widgets' });
  const env = { CLAUDE_CODE_SESSION_ID: 'abcdef01-1111-4222-8333-444444444444' };
  const started = await runVerb(
    home,
    ['agent', 'start', '--self', '--role', role, '--card', card.id, '--task', 't', ...flags],
    env,
  );
  assert.equal(started.code, 0, started.stderr);
  git(repo, 'checkout', '-q', 'main');
  const moved = commitFile(repo, 'other.txt', 'other\n', 'main moves');
  const tip = redo(repo, moved);
  const done = await runVerb(
    home,
    ['agent', 'finish', '--self', '--state', 'done', '--commit', tip],
    env,
  );
  assert.equal(done.code, 0, done.stderr);
  return { approval: readApproval(stories, id), first, tip };
}

test('a --self fixer run that records a rebase carries the approval, as a dispatched fixer run does', async () => {
  const { approval, first, tip } = await selfRebase('fixer', '--rebase');
  assert.equal(approval?.head_oid, tip);
  assert.equal(approval?.carried?.via, 'rebase');
  assert.equal(approval?.carried?.from, first);
});

test('a --self author run clears the approval at its start, so its rebase carries nothing', async () => {
  const { approval } = await selfRebase('author');
  assert.equal(approval, null);
});

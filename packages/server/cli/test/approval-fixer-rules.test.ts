// The rules for which fixer keeps an approved story's approval, by `runVerb` (a temp home and a temp git repo, no spawn). The
// rules themselves are core's carry-approval.ts; this checks them through the verbs a card's runs go through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { git } from '@once-upon-a-diff/test-kit/git';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readApproval } from '@once-upon-a-diff/stories/story-state';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { recordStoryCard } from '@once-upon-a-diff/core/features/cards/story-card';
import { runVerb, tmp, writeJson } from './helpers.ts';

const SID = 'abcd1234';
const LONG_AGO = '2020-01-01T00:00:00Z';

/** An approved story on `feature` (one commit editing a.txt's top line over `main`), its card, and ways to start and finish runs on it. */
async function world() {
  const home = tmp('home');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('sessions') });
  const repo = tmp('repo');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  writeFileSync(path.join(repo, 'a.txt'), '1\n2\n3\n4\n5\n6\n');
  writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'feature');
  const head = () => git(repo, 'rev-parse', 'HEAD');
  const edit = (file: string, text: string, message: string) => {
    writeFileSync(path.join(repo, file), text);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', message);
  };
  const amend = (file: string, text: string) => {
    writeFileSync(path.join(repo, file), text);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '--amend', '--no-edit');
  };
  const onMain = (file: string, text: string, date?: string) => {
    git(repo, 'checkout', '-q', 'main');
    const env = { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    for (const [key, value] of Object.entries(env)) {
      if (value) {
        process.env[key] = value;
      }
    }
    try {
      edit(file, text, `main moves ${file}`);
    } finally {
      delete process.env.GIT_AUTHOR_DATE;
      delete process.env.GIT_COMMITTER_DATE;
    }
    git(repo, 'checkout', '-q', 'feature');
  };
  edit('a.txt', 'one\n2\n3\n4\n5\n6\n', 'edit the top');
  const chapters = path.join(tmp('ch'), 'chapters.json');
  writeJson(chapters, {
    title: 'One commit',
    chapters: [{ refs: [], title: 'Chapter 1', narrative: 'Told.', files: ['a.txt'] }],
  });
  const { id } = createLocalStory({ home, repo, base: 'main', head: 'HEAD', chapters });
  const backlog = new BacklogStore(home);
  const item = backlog.add({ title: 'The work', repo: 'acme/widgets' });
  backlog.start(item.id, { branch: 'feature' });
  recordStoryCard(home, { story: id, card: item.id, takeSlot: true });
  const cli = (...args: string[]) => runVerb(home, args, {}, repo);
  const start = (name: string, role: string, ...flags: string[]) =>
    cli(
      'agent',
      'start',
      name,
      '--role',
      role,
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
  const finish = (name: string, ...flags: string[]) =>
    cli('agent', 'finish', name, '--card', item.id, '--sid', SID, '--outcome', 'ok', ...flags);
  const approve = async () => {
    const done = await cli('approve', id);
    assert.equal(done.code, 0, done.stderr);
    return head();
  };
  const stored = () => readApproval(new StoryStore({ home }), id);
  const column = async () =>
    JSON.parse((await cli('card', 'status', item.id, '--json')).stdout).board_column;
  const dispatchBrief = (...args: string[]) => {
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'worktree', 'add', '-q', `${repo}-worktrees/feature`, 'feature');
    return cli('dispatch', item.id, ...args, '--sid', SID, '--json');
  };
  return {
    home,
    repo,
    id,
    card: item.id,
    dispatchBrief,
    head,
    edit,
    amend,
    onMain,
    cli,
    start,
    finish,
    approve,
    stored,
    column,
  };
}

test('a fixer with no keep flag, running when the approval came, carries a pure rebase but not one that also amended code', async () => {
  const pure = await world();
  assert.equal((await pure.start('plain', 'fixer')).code, 0);
  await pure.approve();
  pure.onMain('b.txt', 'b2\n');
  git(pure.repo, 'rebase', '-q', 'main');
  const rebased = pure.head();
  const carried = await pure.finish('plain', '--commit', rebased);
  assert.match(carried.stdout, /approval carried .*rebase/);
  assert.equal(pure.stored()?.head_oid, rebased);

  const edited = await world();
  assert.equal((await edited.start('plain', 'fixer')).code, 0);
  const first = await edited.approve();
  edited.onMain('b.txt', 'b2\n');
  git(edited.repo, 'rebase', '-q', 'main');
  edited.amend('c.txt', 'unreviewed\n');
  const done = await edited.finish('plain', '--commit', edited.head());
  assert.doesNotMatch(done.stdout, /approval carried/);
  assert.equal(edited.stored()?.head_oid, first);
  assert.notEqual(await edited.column(), 'ship');
});

test('a conflict fix that began on work nobody approved carries nothing, and says why', async () => {
  const scene = await world();
  const first = await scene.approve();
  scene.amend('c.txt', 'added after the approval, no run\n');
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  scene.onMain('b.txt', 'b2\n');
  git(scene.repo, 'rebase', '-q', 'main');
  scene.amend('d.txt', 'the conflict fix\n');
  const done = await scene.finish('cf', '--commit', scene.head());
  assert.match(
    done.stdout,
    /approval not carried \(cf\): the run started at [0-9a-f]+, not at the approved/,
  );
  assert.equal(scene.stored()?.head_oid, first);
});

test('a conflict fix holds the card in Agent checks until a critic has finished after it', async () => {
  const scene = await world();
  await scene.approve();
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  scene.edit('two.txt', 'two\n', 'two');
  const done = await scene.finish('cf', '--commit', scene.head());
  assert.match(done.stdout, /approval carried \(conflict fix cf\): .*, not checked by a critic$/m);
  assert.equal(await scene.column(), 'checks');
  assert.equal((await scene.start('crit', 'critic')).code, 0);
  assert.equal((await scene.finish('crit', '--findings', '0')).code, 0);
  assert.equal(await scene.column(), 'ship');
});

test('a conflict fix is not held when the card skips its critic', async () => {
  const scene = await world();
  new BacklogStore(scene.home).skipCritic(scene.card, true);
  await scene.approve();
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  scene.edit('two.txt', 'two\n', 'two');
  assert.match(
    (await scene.finish('cf', '--commit', scene.head())).stdout,
    /not checked by a critic/,
  );
  assert.equal(await scene.column(), 'ship');
});

test('a fixer clears the approval of the story the card’s slot names, not a newer story on the same branch', async () => {
  const scene = await world();
  await scene.approve();
  const chapters = path.join(tmp('ch2'), 'chapters.json');
  writeJson(chapters, {
    title: 'Another',
    chapters: [{ refs: [], title: 'Chapter 1', narrative: 'Told.', files: ['a.txt'] }],
  });
  const other = createLocalStory({
    home: scene.home,
    repo: scene.repo,
    base: 'main',
    head: 'HEAD',
    chapters,
    id: 'local-newer',
  }).id;
  assert.equal((await scene.cli('approve', other)).code, 0);
  assert.equal((await scene.start('plain', 'fixer')).code, 0);
  assert.equal(scene.stored(), null);
  assert.ok(readApproval(new StoryStore({ home: scene.home }), other));
});

test('a resumed fixer clears the approval, and a resumed critic does not', async () => {
  const scene = await world();
  assert.equal((await scene.start('again', 'fixer')).code, 0);
  assert.equal((await scene.finish('again')).code, 0);
  assert.equal((await scene.start('look', 'critic')).code, 0);
  assert.equal((await scene.finish('look', '--findings', '0')).code, 0);
  await scene.approve();
  const looked = await scene.cli(
    'agent',
    'start',
    'look',
    '--resume',
    '--sid',
    SID,
    '--cwd',
    scene.repo,
  );
  assert.equal(looked.code, 0, looked.stderr);
  assert.doesNotMatch(looked.stderr, /approval cleared/);
  assert.ok(scene.stored());
  const resumed = await scene.cli(
    'agent',
    'start',
    'again',
    '--resume',
    '--sid',
    SID,
    '--cwd',
    scene.repo,
  );
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stderr, /approval cleared: new work starts on/);
  assert.equal(scene.stored(), null);
});

test('an author registered by --kind with no role clears the approval', async () => {
  const scene = await world();
  await scene.approve();
  const started = await scene.cli(
    'agent',
    'start',
    'build',
    '--kind',
    'author',
    '--branch',
    'feature',
    '--repo',
    'acme/widgets',
    '--task',
    't',
    '--sid',
    SID,
    '--cwd',
    scene.repo,
  );
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stderr, /approval cleared: new work starts on/);
  assert.equal(scene.stored(), null);
});

test('a listener restarted after the approval was cleared is not handed the old `approved` row, and it does not come back', async () => {
  const scene = await world();
  const wait = () =>
    scene.cli(
      'wait',
      '--story',
      scene.id,
      '--consumer',
      'story-listener',
      '--timeout',
      '1',
      '--no-auto-stop',
      '--json',
    );
  assert.doesNotMatch((await wait()).stdout, /approved/);
  await scene.approve();
  assert.equal((await scene.start('fix-it', 'fixer')).code, 0);
  assert.equal(scene.stored(), null);
  assert.doesNotMatch((await wait()).stdout, /"approved"/);
  await scene.approve();
  assert.match((await wait()).stdout, /"approved"/);
});

test('the critic of a conflict fix is told the approved commit and the fixer’s task', async () => {
  const scene = await world();
  const first = await scene.approve();
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  scene.edit('two.txt', 'two\n', 'two');
  await scene.finish('cf', '--commit', scene.head());
  const brief = await scene.dispatchBrief('--role', 'critic');
  assert.match(brief.stdout, new RegExp(`kept the approval of ${first.slice(0, 7)}`));
  assert.match(brief.stdout, /Its task: t/);
});

test('a --rebase run that also amended code carries, says the patches differ, and the critic is told to compare them', async () => {
  const scene = await world();
  const first = await scene.approve();
  assert.equal((await scene.start('rb', 'fixer', '--rebase')).code, 0);
  scene.onMain('b.txt', 'b2\n');
  git(scene.repo, 'rebase', '-q', 'main');
  scene.amend('c.txt', 'one more file\n');
  const done = await scene.finish('rb', '--commit', scene.head());
  assert.match(
    done.stdout,
    /approval carried .* \(rebase rb\): the patches differ from the approved ones, 1 files, \+1\/-0 beyond/,
  );
  assert.equal(scene.stored()?.carried?.from, first);
  const brief = await scene.dispatchBrief('--role', 'critic');
  assert.match(brief.stdout, /rebase that kept the approval/);
});

test('the delta of a conflict fix leaves out what the base gained', async () => {
  const scene = await world();
  await scene.approve();
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  scene.onMain('b.txt', 'b2\nb3\nb4\n');
  scene.onMain('e.txt', 'e\n');
  git(scene.repo, 'rebase', '-q', 'main');
  scene.amend('c.txt', 'the fix\n');
  const done = await scene.finish('cf', '--commit', scene.head());
  assert.match(done.stdout, /1 files, \+1\/-0 beyond/);
});

test('a conflict fix made by merging carries nothing and says to rebase; its brief says so too', async () => {
  const scene = await world();
  const first = await scene.approve();
  scene.onMain('b.txt', 'b2\n', LONG_AGO);
  assert.equal((await scene.start('cf', 'fixer', '--conflict-fix')).code, 0);
  git(scene.repo, 'merge', '-q', '--no-edit', 'main');
  const done = await scene.finish('cf', '--commit', scene.head());
  assert.match(
    done.stdout,
    /approval not carried \(cf\): .*rebase onto the other branch, do not merge/,
  );
  assert.equal(scene.stored()?.head_oid, first);
  const brief = await scene.dispatchBrief(
    '--role',
    'fixer',
    '--conflict-fix',
    '--check',
    'ok',
    '--task',
    't',
  );
  assert.match(brief.stdout, /rebasing onto the other branch, never by merging it/);
});

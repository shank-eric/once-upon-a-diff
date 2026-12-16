// Clean up keeps a worktree's stories: it moves each real story folder to the once-upon home before git removes the folder.
// It takes the scanner and cleanWorktree over a real repo and worktree, and the story store over the home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import '@once-upon-a-diff/test-kit/env';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { git, worktreeFixture as fixture } from '@once-upon-a-diff/test-kit/git';
import { runCommand, type Runner } from '@once-upon-a-diff/adapters/os';
import { moveDir as runMove } from '@once-upon-a-diff/adapters/stores/fs/files';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readIndex } from '@once-upon-a-diff/stories/placement';
import { cleanWorktree, type CleanInput } from '../src/worktrees/worktree-clean.ts';
import { moveStories } from '../src/worktrees/worktree-story-move.ts';
import { WorktreeScanner } from '../src/worktrees/worktrees.ts';
import { BoardError } from '@once-upon-a-diff/foundation/errors';

const LATER = () => Date.now() + 2 * 3600 * 1000;
const idle = async () => ({ inUse: [], pr: { number: null, state: 'none' as const } });

/** A merged worktree whose `.once-upon/` is excluded the way the story code excludes it. */
function mergedWorktree() {
  const repo = fixture();
  const dir = repo.add('done-work');
  repo.commit(dir, 'done work');
  git(repo.main, 'merge', '-q', '--ff-only', 'done-work');
  writeFileSync(path.join(repo.main, '.git/info/exclude'), '/.once-upon/\n');
  return { repo, dir };
}

function addStory(dir: string, id: string, extra: Record<string, string> = {}) {
  const folder = path.join(dir, '.once-upon', id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ kind: 'local', id }));
  writeFileSync(path.join(folder, 'chapters.json'), JSON.stringify({ title: id, chapters: [] }));
  for (const [name, text] of Object.entries(extra)) {
    writeFileSync(path.join(folder, name), text);
  }
  return folder;
}

async function scannerOf(main: string) {
  const scanner = new WorktreeScanner({ home: tmp('ws-home'), dirs: () => [] });
  scanner.kick([main]);
  await scanner.idle();
  return scanner;
}

function input(scanner: WorktreeScanner, dir: string, over: Partial<CleanInput> = {}): CleanInput {
  return {
    scanner,
    dir,
    ack: [],
    contextOf: idle,
    keepBranches: [],
    home: tmp('story-home'),
    now: LATER,
    ...over,
  };
}

const refused = async (promise: Promise<unknown>, message: RegExp) => {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof BoardError, String(err));
    assert.equal(err.status, 409);
    assert.match(err.message, message);
    return true;
  });
};

const logOf = (home: string) =>
  readFileSync(path.join(home, 'worktree-cleanups.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

test('cleaning a worktree moves its story to the home, readable there, and the folder is gone', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'told-in-worktree', { 'state.txt': 'x' });
  const scanner = await scannerOf(repo.main);
  const found = scanner.find(dir);
  assert.deepEqual(found?.stories, ['told-in-worktree']);
  assert.deepEqual(found?.ignored, [], 'a story that will be moved is not an ignored file to lose');
  const request = input(scanner, dir);
  const result = await cleanWorktree(request);
  assert.deepEqual(result.stories, ['told-in-worktree']);
  assert.equal(existsSync(dir), false);
  const target = path.join(request.home, 'told-in-worktree');
  assert.equal(new StoryStore({ home: request.home }).dirOf('told-in-worktree'), target);
  assert.equal(readIndex(request.home)['told-in-worktree'], target);
  assert.equal(readFileSync(path.join(target, 'state.txt'), 'utf8'), 'x');
  const lines = logOf(request.home);
  assert.deepEqual(lines[0].stories, ['told-in-worktree']);
  assert.deepEqual(lines.at(-1).stories, ['told-in-worktree']);
});

test('two stories both move, and an index entry for the old place is rewritten', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'one');
  addStory(dir, 'two');
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  writeFileSync(
    path.join(request.home, 'stories.json'),
    JSON.stringify({ one: path.join(dir, '.once-upon/one') }),
  );
  const result = await cleanWorktree(request);
  assert.deepEqual(result.stories.sort(), ['one', 'two']);
  const store = new StoryStore({ home: request.home });
  assert.equal(store.dirOf('one'), path.join(request.home, 'one'));
  assert.equal(store.dirOf('two'), path.join(request.home, 'two'));
  assert.equal(readIndex(request.home).one, path.join(request.home, 'one'));
});

test('a file under .once-upon that is not a story still needs the ignored-files confirm', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'told');
  writeFileSync(path.join(dir, '.once-upon', 'notes.txt'), 'mine');
  mkdirSync(path.join(dir, '.once-upon', 'half'));
  writeFileSync(path.join(dir, '.once-upon', 'half', 'meta.json'), '{}');
  symlinkSync(path.join(dir, 'a.txt'), path.join(dir, '.once-upon', 'link'));
  const scanner = await scannerOf(repo.main);
  const found = scanner.find(dir);
  assert.deepEqual(found?.stories, ['told']);
  assert.deepEqual(found?.ignored, ['.once-upon/half', '.once-upon/link', '.once-upon/notes.txt']);
  const request = input(scanner, dir);
  await refused(cleanWorktree(request), /ignored files.*\.once-upon\/notes\.txt/);
  assert.ok(existsSync(path.join(dir, '.once-upon/told')), 'nothing moved before the confirm');
  await cleanWorktree({ ...request, ack: ['ignored-files'], seen: found?.ignored });
  assert.ok(existsSync(path.join(request.home, 'told/meta.json')));
  assert.equal(existsSync(dir), false);
});

test('a story whose place in the home is taken refuses the whole clean up, and nothing moves', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'free');
  const taken = addStory(dir, 'taken');
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  mkdirSync(path.join(request.home, 'taken'));
  await refused(
    cleanWorktree(request),
    /story taken .*cannot be moved.*taken.*exists.*nothing was moved/s,
  );
  assert.ok(existsSync(taken));
  assert.ok(existsSync(path.join(dir, '.once-upon/free/meta.json')));
  assert.equal(existsSync(path.join(request.home, 'free')), false);
  assert.ok(existsSync(dir));
  assert.equal(existsSync(path.join(request.home, 'worktree-cleanups.jsonl')), false);
});

test('a move that fails refuses the clean up with the folder untouched', async () => {
  const { repo, dir } = mergedWorktree();
  const story = addStory(dir, 'stuck');
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  chmodSync(request.home, 0o555);
  try {
    await refused(cleanWorktree(request), /story stuck cannot be moved.*could not be moved/s);
  } finally {
    chmodSync(request.home, 0o755);
  }
  assert.ok(existsSync(path.join(story, 'meta.json')));
  assert.ok(existsSync(dir));
});

test('a move that fails partway puts the earlier ones back', () => {
  const { dir } = mergedWorktree();
  addStory(dir, 'a');
  addStory(dir, 'b');
  const home = tmp('rollback-home');
  let moves = 0;
  const mover = (from: string, dest: string) => {
    moves += 1;
    return moves === 2 ? false : runMove(from, dest);
  };
  assert.throws(() => moveStories(home, dir, ['a', 'b'], { mover }), /story b cannot be moved/);
  assert.ok(existsSync(path.join(dir, '.once-upon/a/meta.json')), 'the first is back');
  assert.ok(existsSync(path.join(dir, '.once-upon/b/meta.json')));
  assert.equal(existsSync(path.join(home, 'a')), false);
  assert.deepEqual(readIndex(home), {});
});

test('git failing to remove after the move leaves the stories in the home, and the answer says so', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'kept');
  const scanner = await scannerOf(repo.main);
  const refusing: Runner = async (cmd, args, timeoutMs) =>
    args.includes('remove')
      ? { code: 128, stdout: '', stderr: 'fatal: nope\n', timedOut: false }
      : runCommand(cmd, args, timeoutMs);
  const request = input(scanner, dir, { run: refusing });
  await refused(
    cleanWorktree(request),
    /git refused: nope.*1 story \(kept\) was moved to your once-upon home and still opens there/s,
  );
  assert.equal(
    new StoryStore({ home: request.home }).dirOf('kept'),
    path.join(request.home, 'kept'),
  );
  assert.equal(existsSync(path.join(dir, '.once-upon/kept')), false);
  assert.ok(existsSync(dir));
  assert.deepEqual(
    logOf(request.home).map((line) => [line.phase, line.stories]),
    [
      ['attempt', ['kept']],
      ['failed', ['kept']],
    ],
  );
});

const metaOf = (folder: string) => JSON.parse(readFileSync(path.join(folder, 'meta.json'), 'utf8'));

test('a local story without repo and checkout gets them from the worktree facts, a value that is there stays, a PR story is left alone', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'bare');
  const half = addStory(dir, 'half');
  writeFileSync(
    path.join(half, 'meta.json'),
    JSON.stringify({ kind: 'local', id: 'half', repo: 'other/own' }),
  );
  const pr = addStory(dir, 'pr');
  writeFileSync(path.join(pr, 'meta.json'), JSON.stringify({ kind: 'github', id: 'pr' }));
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  await cleanWorktree(request);
  const stored = (id: string) => metaOf(path.join(request.home, id));
  assert.equal(stored('bare').repo, 'acme/widgets');
  assert.equal(stored('bare').checkout, repo.main);
  assert.equal(stored('half').repo, 'other/own');
  assert.equal(stored('half').checkout, repo.main);
  assert.deepEqual(stored('pr'), { kind: 'github', id: 'pr' });
});

test('a meta.json that cannot be written refuses, and every story is back with its own meta', () => {
  const { dir } = mergedWorktree();
  const first = addStory(dir, 'a');
  const second = addStory(dir, 'b');
  const home = tmp('meta-home');
  chmodSync(second, 0o555);
  try {
    assert.throws(
      () => moveStories(home, dir, ['a', 'b'], { repo: 'acme/widgets', checkout: '/main' }),
      /story b cannot be moved.*nothing was moved/s,
    );
  } finally {
    chmodSync(second, 0o755);
  }
  assert.deepEqual(metaOf(first), { kind: 'local', id: 'a' });
  assert.deepEqual(metaOf(second), { kind: 'local', id: 'b' });
  assert.equal(existsSync(path.join(home, 'a')), false);
  assert.deepEqual(readIndex(home), {});
});

test('a story the index puts in another folder that is still a story refuses, naming that folder', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'dup');
  const current = addStory(repo.main, 'dup', { 'new.txt': 'current' });
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  writeFileSync(path.join(request.home, 'stories.json'), JSON.stringify({ dup: current }));
  await refused(cleanWorktree(request), new RegExp(`story dup .*stories\\.json.*${current}`, 's'));
  assert.ok(existsSync(path.join(dir, '.once-upon/dup/meta.json')));
  assert.equal(existsSync(path.join(request.home, 'dup')), false);
  assert.equal(readIndex(request.home).dup, current);
});

test('a story that appears after the status was read refuses, and the worktree stays', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'early');
  const scanner = await scannerOf(repo.main);
  const late = (): ReturnType<typeof idle> => {
    addStory(dir, 'late');
    return idle();
  };
  const request = input(scanner, dir, { contextOf: late });
  await refused(cleanWorktree(request), /\blate\b.*appeared.*1 story \(early\)/s);
  assert.ok(existsSync(path.join(dir, '.once-upon/late/meta.json')));
  assert.ok(existsSync(dir));
});

test('everything else under .once-upon is named in the confirm: rebuildable names too, and past the cap of 30', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'told');
  const folder = path.join(dir, '.once-upon');
  for (const name of ['build', 'run.log', 'secrets.local.json']) {
    writeFileSync(path.join(folder, name), 'x');
  }
  for (let count = 10; count < 41; count += 1) {
    writeFileSync(path.join(folder, `loose-${count}`), 'x');
  }
  const scanner = await scannerOf(repo.main);
  const found = scanner.find(dir);
  for (const name of ['build', 'run.log', 'secrets.local.json', 'loose-40']) {
    assert.ok(found?.ignored.includes(`.once-upon/${name}`), name);
  }
});

test('a rollback that cannot put a story back says where it is', () => {
  const { dir } = mergedWorktree();
  addStory(dir, 'a');
  addStory(dir, 'b');
  const home = tmp('stuck-home');
  let moves = 0;
  const mover = (from: string, dest: string) => {
    moves += 1;
    return moves === 1 ? runMove(from, dest) : false;
  };
  assert.throws(
    () => moveStories(home, dir, ['a', 'b'], { mover }),
    (err: unknown) => {
      assert.ok(err instanceof BoardError);
      assert.match(err.message, /story b cannot be moved/);
      assert.match(err.message, /now in your once-upon home.*\ba\b/s);
      assert.doesNotMatch(err.message, /nothing was moved/);
      return true;
    },
  );
  assert.ok(existsSync(path.join(home, 'a/meta.json')));
  assert.equal(readIndex(home).a, path.join(home, 'a'));
});

test('a story folder with a file git tracks refuses before anything moves', async () => {
  const { repo, dir } = mergedWorktree();
  addStory(dir, 'free');
  const tracked = addStory(dir, 'tracked');
  git(dir, 'add', '-f', path.join(tracked, 'meta.json'));
  git(dir, 'commit', '-q', '-m', 'track a story file');
  git(repo.main, 'merge', '-q', '--ff-only', 'done-work');
  const scanner = await scannerOf(repo.main);
  const request = input(scanner, dir);
  await refused(
    cleanWorktree(request),
    /story tracked .*git tracks.*meta\.json.*nothing was moved/s,
  );
  assert.ok(existsSync(path.join(dir, '.once-upon/free/meta.json')));
  assert.equal(existsSync(path.join(request.home, 'free')), false);
  assert.ok(existsSync(dir));
});

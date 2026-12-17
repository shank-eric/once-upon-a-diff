import '@once-upon-a-diff/test-kit/env';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { worktreeFixture } from '@once-upon-a-diff/test-kit/git';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { runCommand, type Runner } from '@once-upon-a-diff/adapters/os';
import { WorktreeScanner } from '../src/worktrees/worktrees.ts';

const SHORT = { timeoutMs: 5000 };

test('a du that hangs does not stop the next scan, which sees the branch’s new commit', async () => {
  const repo = worktreeFixture();
  const dir = repo.add('one');
  repo.commit(dir, 'work');
  let now = Date.now();
  let measured = 0;
  const release: (() => void)[] = [];
  const run: Runner = async (cmd, args, timeoutMs) => {
    if (cmd !== 'du') {
      return runCommand(cmd, args, timeoutMs);
    }
    measured += 1;
    await new Promise<void>((resolve) => release.push(resolve));
    return { code: 0, stdout: '42\t/x\n', timedOut: false };
  };
  const scanner = new WorktreeScanner({
    home: tmp('wt-home'),
    dirs: () => [],
    run,
    now: () => now,
  });
  scanner.kick([repo.main]);
  await waitFor(() => measured === 1 && !scanner.read().scanning, {
    ...SHORT,
    label: 'the scan to end while du hangs',
  });
  const head = scanner.read().items[0].head;
  repo.commit(dir, 'more work', 2);
  now += 61 * 1000;
  scanner.kick([repo.main]);
  await waitFor(() => !scanner.read().scanning && scanner.read().items[0].head !== head, {
    ...SHORT,
    label: 'the next scan to see the new commit',
  });
  assert.equal(measured, 1, 'one size run at a time: the second scan starts no second du');
  release.forEach((resolve) => resolve());
  await scanner.idle();
  assert.equal(scanner.read().items[0].sizeKb, 42, 'the size lands on the newer scan’s facts');
});

test('a slow du does not stretch the wait before the next scan', async () => {
  const repo = worktreeFixture();
  repo.add('one');
  let now = Date.now();
  const run: Runner = async (cmd, args, timeoutMs) => {
    if (cmd === 'du') {
      now += 30 * 60 * 1000;
      return { code: 0, stdout: '7\t/x\n', timedOut: false };
    }
    return runCommand(cmd, args, timeoutMs);
  };
  const scanner = new WorktreeScanner({
    home: tmp('wt-home'),
    dirs: () => [],
    run,
    now: () => now,
  });
  scanner.kick([repo.main]);
  await scanner.idle();
  const first = scanner.read().finished;
  now += 61 * 1000;
  scanner.kick([repo.main]);
  assert.equal(scanner.read().scanning, true, 'a minute on, the next scan starts');
  await scanner.idle();
  assert.notEqual(scanner.read().finished, first);
});

test('a du that ends while the scan is between its first stage and its swap is kept', async () => {
  const repo = worktreeFixture();
  const dir = repo.add('one');
  let other = '';
  let now = Date.now();
  const release: (() => void)[] = [];
  let holdOther: Promise<void> | null = null;
  let held = false;
  let inflight = 0;
  const run: Runner = async (cmd, args, timeoutMs) => {
    if (cmd === 'du') {
      await new Promise<void>((resolve) => release.push(resolve));
      return { code: 0, stdout: '42\t/x\n', timedOut: false };
    }
    if (holdOther && args[1] === other) {
      held = true;
      await holdOther;
    }
    inflight += 1;
    try {
      return await runCommand(cmd, args, timeoutMs);
    } finally {
      inflight -= 1;
    }
  };
  const scanner = new WorktreeScanner({
    home: tmp('wt-home'),
    dirs: () => [],
    run,
    now: () => now,
  });
  scanner.kick([repo.main]);
  await waitFor(() => release.length === 1 && !scanner.read().scanning, {
    ...SHORT,
    label: 'the first scan to end while du hangs',
  });
  other = repo.add('two');
  let open: () => void = () => undefined;
  holdOther = new Promise<void>((resolve) => {
    open = resolve;
  });
  now += 61 * 1000;
  scanner.kick([repo.main]);
  await waitFor(() => held && inflight === 0, {
    ...SHORT,
    label: 'the second scan to be held in its first stage, the other worktree done',
  });
  release[0]();
  await waitFor(
    () => scanner.read().items.some((item) => item.path === dir && item.sizeKb === 42),
    {
      ...SHORT,
      label: 'the size to land',
    },
  );
  open();
  await waitFor(() => !scanner.read().scanning, { ...SHORT, label: 'the second scan to end' });
  assert.equal(scanner.find(dir)?.sizeKb, 42, 'the swap keeps the size measured meanwhile');
  release.forEach((resolve) => resolve());
  await scanner.idle();
});

test('a du that ends while refreshOne reads the status is kept', async () => {
  const repo = worktreeFixture();
  const dir = repo.add('one');
  let heldStatus: Promise<void> | null = null;
  let held = false;
  const release: (() => void)[] = [];
  const run: Runner = async (cmd, args, timeoutMs) => {
    if (cmd === 'du') {
      await new Promise<void>((resolve) => release.push(resolve));
      return { code: 0, stdout: '42\t/x\n', timedOut: false };
    }
    if (heldStatus && args.includes('status')) {
      held = true;
      await heldStatus;
    }
    return runCommand(cmd, args, timeoutMs);
  };
  const scanner = new WorktreeScanner({ home: tmp('wt-home'), dirs: () => [], run });
  scanner.kick([repo.main]);
  await waitFor(() => release.length === 1 && !scanner.read().scanning, {
    ...SHORT,
    label: 'the scan to end while du hangs',
  });
  let open: () => void = () => undefined;
  heldStatus = new Promise<void>((resolve) => {
    open = resolve;
  });
  const refreshed = scanner.refreshOne(dir);
  await waitFor(() => held, { ...SHORT, label: 'refreshOne to be held at the status' });
  release[0]();
  await waitFor(() => scanner.find(dir)?.sizeKb === 42, { ...SHORT, label: 'the size to land' });
  open();
  assert.equal((await refreshed)?.sizeKb, 42);
  assert.equal(scanner.find(dir)?.sizeKb, 42, 'the refreshed item keeps the size');
  await scanner.idle();
});

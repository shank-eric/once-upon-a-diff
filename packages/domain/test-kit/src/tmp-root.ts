import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// One parent per test process in <tmpdir>/once-upon-tests/<pid>-<ms>, removed on exit; a load removes dead, hour-old parents of killed or signalled runs.
export const OS_TMPDIR = process.env.ONCE_UPON_TEST_OS_TMPDIR ?? os.tmpdir();
const BASE = path.join(OS_TMPDIR, 'once-upon-tests');
const PARENT_NAME = /^(\d+)-(\d+)$/;
const STALE_MS = 60 * 60 * 1000;

const isDead = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

function remove(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // left for a later sweep
  }
}

function sweepEarlierRuns(): void {
  for (const name of readdirSync(BASE)) {
    const match = PARENT_NAME.exec(name);
    if (!match || Date.now() - Number(match[2]) < STALE_MS || !isDead(Number(match[1]))) {
      continue;
    }
    remove(path.join(BASE, name));
  }
}

function enter(): void {
  if (process.env.ONCE_UPON_TEST_OS_TMPDIR) {
    return;
  }
  mkdirSync(BASE, { recursive: true });
  sweepEarlierRuns();
  const parent = path.join(BASE, `${process.pid}-${Date.now()}`);
  mkdirSync(parent);
  process.env.ONCE_UPON_TEST_OS_TMPDIR = OS_TMPDIR;
  process.env.TMPDIR = parent;
  process.on('exit', () => remove(parent));
}

enter();

/* 0700 folder, 0600 files; a missing or unreadable file gives the fallback, so a damaged file never stops the tool. */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { lockFolder } from '@once-upon-a-diff/adapters/stores/fs/folder-lock';
import { LOCK_RULES } from '@once-upon-a-diff/adapters/stores/fs/lock-rule';
import {
  appendText,
  ensureDir,
  ownerOnly,
  removeDir,
} from '@once-upon-a-diff/adapters/stores/fs/files';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';

export const usageDir = (home: string) => path.join(home, 'usage');
const fileOf = (home: string, name: string) => path.join(usageDir(home), name);

/** The stored JSON file, or the fallback. */
export function readUsageJson<T>(home: string, name: string, fallback: T | null = null): T | null {
  return readJson<T>(fileOf(home, name), fallback);
}

/** Writes a stored JSON file atomically, making the folder (0700) when it is not there. */
export function writeUsageJson(home: string, name: string, value: unknown): void {
  ownerOnly(home);
  ensureDir(usageDir(home), 0o700);
  writeJsonAtomic(fileOf(home, name), value, 0o600);
}

/** A stored text file's text, or '' when it is not there. */
export function readUsageText(home: string, name: string): string {
  try {
    return readFileSync(fileOf(home, name), 'utf8');
  } catch {
    return '';
  }
}

/** A stored file's size in bytes, or 0. */
export function usageFileSize(home: string, name: string): number {
  try {
    return statSync(fileOf(home, name)).size;
  } catch {
    return 0;
  }
}

/** Appends one line to a stored log, unless it is already `cap` bytes. One small append is atomic, so runs at the same moment do not tear each other's lines. */
export function appendUsageLine(home: string, name: string, line: string, cap: number): void {
  if (usageFileSize(home, name) >= cap) {
    return;
  }
  ownerOnly(home);
  ensureDir(usageDir(home), 0o700);
  appendText(fileOf(home, name), `${line}\n`, 0o600);
}

const SETTINGS = 'settings.json';

/** A running bridge compares it with its start-up number before writing: if it moved, its held data was cleared and is dropped. */
export function clearEpoch(home: string): number {
  const epoch = readUsageJson<{ epoch?: unknown }>(home, SETTINGS)?.epoch;
  return typeof epoch === 'number' ? epoch : 0;
}

export function clearUsage(home: string): void {
  const settings = readUsageJson<Record<string, unknown>>(home, SETTINGS) ?? {};
  const epoch = clearEpoch(home) + 1;
  removeDir(usageDir(home));
  writeUsageJson(home, SETTINGS, { ...settings, epoch });
}

// The named exception in LOCK_RULES: the wait (1.5 s) is below stale (5 s), because usage must never block a tool.

/** When the folder can't be made or removed, the work runs anyway: the tool must never hang. */
export function withUsageLock<T>(home: string, name: string, work: () => T): T {
  ownerOnly(home);
  ensureDir(usageDir(home), 0o700);
  let release: (() => void) | null = null;
  try {
    release = lockFolder(fileOf(home, name), LOCK_RULES.usage);
  } catch {
    /* the folder cannot be written or the lock cannot be cleared: no lock to wait for, the work runs without it */
  }
  try {
    return work();
  } finally {
    release?.();
  }
}

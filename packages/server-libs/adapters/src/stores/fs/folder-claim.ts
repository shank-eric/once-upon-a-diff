import * as fs from 'node:fs';

const CLAIM_STALE_MS = 10_000;

export interface FolderIdentity {
  ino: number;
  birthtimeMs: number;
}

function lockedError(): NodeJS.ErrnoException {
  return Object.assign(new Error('Lock file is already being held'), {
    code: 'ELOCKED',
  }) as NodeJS.ErrnoException;
}

export function identityOf(target: string): FolderIdentity | null {
  try {
    const now = fs.statSync(target);
    return { ino: now.ino, birthtimeMs: now.birthtimeMs };
  } catch {
    return null;
  }
}

/** Linux hands a freed inode straight back, so the birth time tells a new folder from the one seen. */
export function isSameFolder(now: FolderIdentity, seen: FolderIdentity): boolean {
  return now.ino === seen.ino && now.birthtimeMs === seen.birthtimeMs;
}

function isSeen(target: string, seen: FolderIdentity): boolean {
  return isSameFolder(fs.statSync(target), seen);
}

function takeClaim(claim: string, own: boolean): boolean | null {
  try {
    fs.mkdirSync(claim);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      if (own) {
        return null;
      }
      throw error;
    }
    try {
      if (Date.now() - fs.statSync(claim).mtimeMs > CLAIM_STALE_MS) {
        fs.rmdirSync(claim);
      }
    } catch {
      // gone since
    }
    return false;
  }
}

/** Removes the lock folder only if it is still the one judged; `own` (a holder's release) goes on when no claim can be made. */
export function removeJudged(target: string, seen: FolderIdentity, own = false): void {
  if (!isSeen(target, seen)) {
    throw lockedError();
  }
  const claim = `${target}.take-${seen.ino}-${seen.birthtimeMs}`;
  const claimed = takeClaim(claim, own);
  if (claimed === false) {
    throw lockedError();
  }
  try {
    if (!isSeen(target, seen)) {
      throw lockedError();
    }
    fs.rmdirSync(target);
  } finally {
    if (claimed) {
      try {
        fs.rmdirSync(claim);
      } catch {
        // already cleared
      }
    }
  }
}

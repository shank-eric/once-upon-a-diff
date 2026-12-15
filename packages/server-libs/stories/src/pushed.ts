/*
 * What origin held for a story's branch when it was last looked at: <home>/state/<id>/pushed.json, {oid, at}. A push counts
 * as approving the story only when origin's tip moves off this baseline to exactly the story's head by a push (core's
 * review/approve-on-push.ts), so a branch that was already on origin before the story, or an approval that was undone, is
 * never approved by what is already there. `oid` null: origin had no such branch. Telling a story (re)writes it, and a
 * retell at the same head keeps it.
 */
import { commitOf } from '@once-upon-a-diff/adapters/git';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';

export const PUSHED_FILE = 'pushed.json';

export interface PushedBaseline {
  oid: string | null;
  at: string;
}

/** The local copy of origin's branch (refreshed by a push or a fetch, never by a network call here), or null. */
export const originTipOf = (repo: string, branch: string): string | null =>
  commitOf(repo, `refs/remotes/origin/${branch}`);

/** The story's baseline, or null when none was stored. */
export function readPushed(home: string, id: string): PushedBaseline | null {
  const raw = readJson<Partial<PushedBaseline> | null>(stateFile(home, id, PUSHED_FILE), null);
  if (!raw || typeof raw !== 'object' || (typeof raw.oid !== 'string' && raw.oid !== null)) {
    return null;
  }
  return { oid: raw.oid, at: typeof raw.at === 'string' ? raw.at : '' };
}

/** Stores `oid` as the story's baseline. */
export function writePushed(home: string, id: string, oid: string | null): void {
  writeJsonAtomic(stateFileToWrite(home, id, PUSHED_FILE), {
    oid,
    at: new Date().toISOString(),
  });
}

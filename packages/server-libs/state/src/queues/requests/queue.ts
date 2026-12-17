/** Every write is a locked read-modify-write, so a check and the write it decides are one step. */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { updateJson, withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';
import { mergeWrite } from './merge-write.ts';

/** What every queued request has. */
export interface Queued {
  id: string;
  status: string;
  requested_at: string;
  claimed_by?: string;
  claimed_at?: string;
  refreshed_at?: string;
  done_at?: string;
}

/** The files already reported to have a record the check refuses, so a poll doesn't repeat it. */
const reported = new Set<string>();

export class RequestQueue<R extends Queued> {
  declare file: string;
  declare claimFreshMs: number | null;
  declare refreshable: boolean;
  declare check: ((value: unknown) => R | null) | null;
  declare strict: ((value: unknown, key: string) => string[]) | null;
  /** A record `check` refuses is invisible to the queue and carried through every write untouched. */
  constructor(
    file: string,
    {
      claimFreshMs,
      refreshable = false,
      check = null,
      strict = null,
    }: {
      claimFreshMs: number | null;
      refreshable?: boolean;
      check?: ((value: unknown) => R | null) | null;
      strict?: ((value: unknown, key: string) => string[]) | null;
    },
  ) {
    this.file = file;
    this.claimFreshMs = claimFreshMs;
    this.refreshable = refreshable;
    this.check = check;
    this.strict = strict;
  }

  /** The records the check accepts, by key, from the file's parsed JSON (all of them with no check). */
  private accepted(raw: Record<string, unknown>): Record<string, R> {
    if (!this.check) {
      return raw as Record<string, R>;
    }
    const taken: Record<string, R> = {};
    for (const [key, value] of Object.entries(raw)) {
      const record = this.check(value);
      if (record) {
        taken[key] = record;
      }
    }
    if (Object.keys(taken).length < Object.keys(raw).length && !reported.has(this.file)) {
      reported.add(this.file);
      console.error(
        `${path.basename(this.file)}: ${Object.keys(raw).length - Object.keys(taken).length} record(s) do not match contracts/src/files/schemas.ts: left as they are, and not used`,
      );
    }
    return taken;
  }

  /** The requests by key, without the lock (a write is atomic, so a reader never sees half a file). */
  all(): Record<string, R> {
    return this.accepted(readJson<Record<string, unknown>>(this.file, {}) || {});
  }
  pending(): R[] {
    return Object.values(this.all()).filter((request) => request.status === 'pending');
  }
  /** Changes the requests in place under the file's lock, and returns what `change` returns. */
  update<T>(change: (all: Record<string, R>) => T): T {
    if (!this.check) {
      return updateJson<Record<string, R>, T>(this.file, {}, change);
    }
    return withLock(this.file, () => {
      const raw = readJson<Record<string, unknown>>(this.file, {}) ?? {};
      const taken = this.accepted(raw);
      const first = Object.keys(taken);
      // each accepted record as the check read it, to see which fields `change` altered, and the object itself: a record
      // `change` altered in place keeps what the check dropped, one it replaced with another object is that object whole
      const before = Object.fromEntries(first.map((key) => [key, JSON.stringify(taken[key])]));
      const held = Object.fromEntries(first.map((key) => [key, taken[key]]));
      const result = change(taken);
      const { written, made, changed } = mergeWrite({ raw, taken, first, before, held });
      for (const key of made) {
        const problems = this.strict?.(written[key], key) ?? [];
        if (problems.length) {
          throw new Error(
            `${path.basename(this.file)}: refused, ${problems.join('; ')}: ${JSON.stringify(written[key]).slice(0, 300)}`,
          );
        }
      }
      if (changed) {
        writeJsonAtomic(this.file, written);
      }
      return result;
    });
  }

  /** The key of the request with this id, or this key itself (any case), or null. */
  keyOf(all: Record<string, R>, idOrKey: string): string | null {
    const wanted = String(idOrKey).toLowerCase();
    return (
      Object.keys(all).find((k) => all[k].id === idOrKey || k.toLowerCase() === wanted) || null
    );
  }

  /** What a new claim carries besides `claimed_at`. */
  private refreshStamp(stamp: string): { refreshed_at?: string } {
    return this.refreshable ? { refreshed_at: stamp } : {};
  }

  /** Pending and not claimed, or its claim went stale. */
  queued(request: R, now = Date.now()): boolean {
    if (request.status !== 'pending') {
      return false;
    }
    if (this.claimFreshMs === null) {
      return !request.claimed_by;
    }
    return !request.claimed_by || this.claimWentStale(request, now);
  }

  /** Has this claim gone `claimFreshMs` with no sign of life? (A claim stored before `refreshed_at` existed, on a refreshable queue, never does.) */
  private claimWentStale(request: R, now: number): boolean {
    if (this.refreshable && !request.refreshed_at) {
      return false;
    }
    const lastSign = this.refreshable ? request.refreshed_at : request.claimed_at;
    const since = Date.parse(lastSign || '') || 0;
    return !(since && now - since < (this.claimFreshMs as number));
  }

  /** A wait asks every few seconds, so it looks without the lock first and takes it only when something is queued. */
  take(consumer: string, mine: (request: R) => boolean): R[] {
    if (!this.pending().some((request) => this.queued(request) && mine(request))) {
      return [];
    }
    return this.update((all) => {
      const now = Date.now();
      const taken = Object.values(all)
        .filter((request) => this.queued(request, now) && mine(request))
        .sort((first, second) => Date.parse(first.requested_at) - Date.parse(second.requested_at));
      for (const request of taken) {
        const stamp = new Date(now).toISOString();
        Object.assign(request, {
          claimed_by: consumer,
          claimed_at: stamp,
          ...this.refreshStamp(stamp),
        });
      }
      return taken;
    });
  }

  /** Claims (or refreshes the claim on) a pending request; null when there's no pending one by that id or key. */
  claim(idOrKey: string, consumer: string | null): R | null {
    return this.update((all) => {
      const key = this.keyOf(all, idOrKey);
      if (!key || all[key].status !== 'pending') {
        return null;
      }
      // in place: the record keeps whatever this reader did not take from it (see update)
      Object.assign(all[key], {
        claimed_by: consumer || all[key].claimed_by || 'cli',
        claimed_at: new Date().toISOString(),
        ...this.refreshStamp(new Date().toISOString()),
      });
      return all[key];
    });
  }

  finish(idOrKey: string, ending: (request: R) => Partial<R> | null): R | null {
    return this.update((all) => {
      const key = this.keyOf(all, idOrKey);
      if (!key) {
        return null;
      }
      const fields = ending(all[key]);
      if (fields) {
        Object.assign(all[key], { done_at: new Date().toISOString(), ...fields });
      }
      return all[key];
    });
  }
}

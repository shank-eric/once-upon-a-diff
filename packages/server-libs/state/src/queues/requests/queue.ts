/**
 * A request queue in one JSON file: build requests (builds.json) and fix requests (fixes.json). Each request is pending
 * until something finishes it, and a pending one is queued until a wait claims it for its session. Every write is a
 * locked read-modify-write (adapters/stores/fs/lock.ts), so the bridge and CLI processes can't lose each other's writes,
 * and a check and the write it decides (is it still pending? is it still queued?) happen in one step.
 */
import path from 'node:path';
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { updateJson, withLock } from '@once-upon-a-diff/adapters/stores/fs/lock';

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

/**
 * A record as it is on disk with only the fields `change` altered applied to it: a field the check dropped or reshaped (a
 * newer writer's kind, one bad entry of a list) is written back as it was, unless this write meant to change it. An object
 * changed in place is merged the same way, against the object on disk, so a nested field the check dropped survives too.
 */
function merged(onDisk: unknown, was: unknown, now: unknown): unknown {
  if (!isRecord(was) || !isRecord(now)) {
    return now;
  }
  const record: Record<string, unknown> = isRecord(onDisk) ? { ...onDisk } : {};
  for (const field of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (JSON.stringify(was[field]) === JSON.stringify(now[field])) {
      continue;
    }
    if (field in now && now[field] !== undefined) {
      record[field] =
        isRecord(was[field]) && isRecord(now[field]) && isRecord(record[field])
          ? merged(record[field], was[field], now[field])
          : now[field];
    } else {
      delete record[field];
    }
  }
  return record;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The files already reported to have a record the check refuses, so a poll doesn't repeat it. */
const reported = new Set<string>();

/** What a change did to one record of the file: the value to write (none when it was removed), and whether it was made or changed. */
function settle({
  key,
  raw,
  taken,
  first,
  before,
  held,
}: {
  key: string;
  raw: Record<string, unknown>;
  taken: Record<string, unknown>;
  first: string[];
  before: Record<string, string>;
  held: Record<string, unknown>;
}): { value?: unknown; made: boolean; changed: boolean } {
  if (!(key in taken)) {
    // removed, or a record the check refused, which stays as it was
    return first.includes(key)
      ? { made: false, changed: true }
      : { value: raw[key], made: false, changed: false };
  }
  if (!(key in before)) {
    // a new request under the key of a refused record replaces it
    return { value: taken[key], made: true, changed: true };
  }
  if (JSON.stringify(taken[key]) === before[key]) {
    return { value: raw[key], made: false, changed: false };
  }
  // replaced with another object, not stamped in place
  const replaced = taken[key] !== held[key];
  const value = replaced ? taken[key] : merged(raw[key], JSON.parse(before[key]), taken[key]);
  return { value, made: replaced, changed: true };
}

/**
 * The file's records after a change: each raw record as it was, unless `change` altered its accepted form (then the merge of
 * what the check dropped with the change), removed it, or added one. `made` is the records the write made or replaced, the only
 * ones the strict check is for.
 */
function mergeWrite(
  raw: Record<string, unknown>,
  taken: Record<string, unknown>,
  first: string[],
  before: Record<string, string>,
  held: Record<string, unknown>,
): { written: Record<string, unknown>; made: string[]; changed: boolean } {
  const written: Record<string, unknown> = {};
  const made: string[] = [];
  let changed = false;
  for (const key of Object.keys(raw)) {
    const one = settle({ key, raw, taken, first, before, held });
    if ('value' in one) {
      written[key] = one.value;
    }
    if (one.made) {
      made.push(key);
    }
    changed ||= one.changed;
  }
  for (const key of Object.keys(taken)) {
    if (!(key in written) && !(key in raw)) {
      written[key] = taken[key];
      made.push(key);
      changed = true;
    }
  }
  return { written, made, changed };
}

export class RequestQueue<R extends Queued> {
  declare file: string;
  declare claimFreshMs: number | null;
  declare refreshable: boolean;
  declare check: ((value: unknown) => R | null) | null;
  declare strict: ((value: unknown, key: string) => string[]) | null;
  /**
   * `claimFreshMs`: how long a claim lasts with no refresh before the request is queued again; null, for good.
   * `refreshable`: claims are stamped with `refreshed_at` and expire on it, not on `claimed_at` (which stays the claim's first
   * time); a claim with no `refreshed_at` (one stored before it existed) never expires.
   * `check`: one of the contracts package's readers for the file's record (contracts/src/files/schemas.ts). A record it
   * refuses is invisible to this queue (never listed, claimed or finished) and is carried through every write untouched,
   * since a write rewrites the whole file. With no `check` every record is taken as it is.
   * `strict`: one of the contracts package's strict checks (files/strict.ts). It is run, on the value as it is written, on
   * each record a write creates or replaces with another object, and a problem refuses the whole write (nothing is written
   * and the lock is let go). A stamp on a record already in the file (a claim, a status, `done_at`) is not checked, and neither
   * is a record the write did not touch, so a record that fails it can never stop `take`, `claim` or `finish` of the others.
   */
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
      const { written, made, changed } = mergeWrite(raw, taken, first, before, held);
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

  /**
   * The queued requests `mine` accepts, oldest first, claimed for `consumer` in one write. A wait asks every few seconds,
   * so it looks without the lock first and takes it only when something is queued.
   */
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

  /**
   * Finishes a request by id or key: `ending` gives its new status and fields, or null to leave it as it is (it says
   * whether the request, read under the lock, should end). Stamps done_at. Returns the request either way, or null when
   * there's none.
   */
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

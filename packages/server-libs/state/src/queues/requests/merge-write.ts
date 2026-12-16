/** How a locked write of a request file carries the records its check refused, and what the change altered in the others. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sameJson = (first: unknown, second: unknown) =>
  JSON.stringify(first) === JSON.stringify(second);

/** Applies the one field `now` changed (or removed) to the record on disk. */
function mergeField(
  record: Record<string, unknown>,
  was: Record<string, unknown>,
  now: Record<string, unknown>,
  field: string,
): void {
  if (!(field in now) || now[field] === undefined) {
    delete record[field];
    return;
  }
  const nested = isRecord(was[field]) && isRecord(now[field]) && isRecord(record[field]);
  record[field] = nested ? merged(record[field], was[field], now[field]) : now[field];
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
    if (!sameJson(was[field], now[field])) {
      mergeField(record, was, now, field);
    }
  }
  return record;
}

/** The file as `update` found it: the raw records, the accepted ones after `change`, and the accepted ones as they were. */
export interface Writing {
  raw: Record<string, unknown>;
  taken: Record<string, unknown>;
  first: string[];
  before: Record<string, string>;
  held: Record<string, unknown>;
}

/** What a change did to one record of the file: the value to write (none when it was removed), and whether it was made or changed. */
function settle(
  key: string,
  { raw, taken, first, before, held }: Writing,
): { value?: unknown; made: boolean; changed: boolean } {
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
export function mergeWrite(writing: Writing): {
  written: Record<string, unknown>;
  made: string[];
  changed: boolean;
} {
  const { raw, taken } = writing;
  const written: Record<string, unknown> = {};
  const made: string[] = [];
  let changed = false;
  for (const key of Object.keys(raw)) {
    const one = settle(key, writing);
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

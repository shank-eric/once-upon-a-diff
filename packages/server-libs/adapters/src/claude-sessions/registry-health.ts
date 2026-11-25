/** What the reader found in the registry folder: whether it could be read, and what became of each `<pid>.json` it found. */
export interface RegistryHealth {
  folder: 'ok' | 'missing' | 'unreadable';
  /** files found, whatever became of them (not one that vanished between the listing and the read) */
  seen: number;
  /** of those, JSON this reader does not know the shape of (a field renamed): the sign of a format change */
  skipped: number;
  /** of those, files that did not parse even on a second read: a half-written file or a crashed session's leftover */
  broken: number;
  /** of those, files that could not be read at all (permissions, say) */
  unreadable: number;
}

/** What is wrong with the registry, in a line for doctor, or null when nothing is. Broken files alone are not a problem. */
export function registryProblem({
  folder,
  seen,
  skipped,
  broken,
  unreadable,
}: RegistryHealth): string | null {
  if (folder !== 'ok') {
    return `the sessions folder is ${folder}: Claude Code may have moved it`;
  }
  if (seen && unreadable === seen) {
    return `${seen} session file${seen === 1 ? '' : 's'} found and none could be read: check their permissions`;
  }
  const parsed = seen - broken - unreadable;
  if (skipped && skipped === parsed) {
    return `${parsed} session file${parsed === 1 ? '' : 's'} found and none could be used: Claude Code may have changed their format`;
  }
  return skipped ? `${skipped} of ${parsed} session files could not be used` : null;
}

/** What doctor mentions as information when the registry is fine: files that did not parse or could not be read. */
export function registryNote({ broken, unreadable }: RegistryHealth): string {
  return [
    broken ? `${broken} not valid JSON (half-written or left by a crashed session)` : '',
    unreadable ? `${unreadable} unreadable` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The board's one-line notice: only when files are there and every one that parsed has a shape it does not know. */
export function registryNotice({
  seen,
  skipped,
  broken,
  unreadable,
}: RegistryHealth): string | null {
  return skipped && skipped === seen - broken - unreadable
    ? "Claude Code's session files could not be read: run once-upon doctor"
    : null;
}

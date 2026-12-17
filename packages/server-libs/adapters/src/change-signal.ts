const listeners = new Set<() => void>();

/** Calls `listener` whenever a background look finds a change. Returns what stops it. */
export function onBackgroundChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A background look found something different from what was kept. */
export function announceChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

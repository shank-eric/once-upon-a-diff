import { isRunning, readMode } from './adapters/session.ts';

const CACHE_MS = 5000;

export function countingEnabled(home: string): () => boolean {
  let checked = 0;
  let value = false;
  return () => {
    const now = Date.now();
    if (now - checked > CACHE_MS) {
      checked = now;
      value = (isRunning() || process.env.ONCE_UPON_USAGE === 'force') && readMode(home) !== 'off';
    }
    return value;
  };
}

import { readFileSync } from 'node:fs';
import path from 'node:path';

/** true when the settings text names `needle`, false when it does not or there is no file, 'unreadable' when it cannot be read. */
export function settingsMention(configDir: string, needle: string): boolean | 'unreadable' {
  try {
    return readFileSync(path.join(configDir, 'settings.json'), 'utf8').includes(needle);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? false : 'unreadable';
  }
}

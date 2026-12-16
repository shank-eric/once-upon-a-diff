import type { Layout, Prefs } from '@once-upon-a-diff/contracts/types';
import path from 'node:path';
import { readJson, writeFileAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { ensureDir } from '@once-upon-a-diff/adapters/stores/fs/files';
import { homeDir } from './config.ts';

/** A size worth keeping: a finite number of pixels, rounded, within reason; else undefined. */
const sizeOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 10000
    ? Math.round(value)
    : undefined;

/** The sizes in a saved or posted layout, or undefined when it has none. */
function layoutOf(value: unknown): Layout | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const { width, chatHeight } = value as Record<string, unknown>;
  const layout: Layout = {};
  if (sizeOf(width) !== undefined) {
    layout.width = sizeOf(width);
  }
  if (sizeOf(chatHeight) !== undefined) {
    layout.chatHeight = sizeOf(chatHeight);
  }
  return Object.keys(layout).length ? layout : undefined;
}

/**
 * Page settings the bridge keeps for every story, read on each request so a change needs no restart.
 * Only known keys are kept: {hideWhitespace: boolean, diffView: 'unified' | 'split', layout?: {width?, chatHeight?}}.
 */
const PREF_DEFAULTS: Readonly<Prefs> = Object.freeze({
  hideWhitespace: false,
  diffView: 'unified',
});

export function readPrefs(home = homeDir()): Prefs {
  const saved = readJson<Record<string, unknown>>(path.join(home, 'prefs.json'), {}) || {};
  const layout = layoutOf(saved.layout);
  return {
    ...PREF_DEFAULTS,
    hideWhitespace: saved.hideWhitespace === true,
    diffView: saved.diffView === 'split' ? 'split' : 'unified',
    ...(layout && { layout }),
  };
}

export function writePrefs(patch: Record<string, unknown>, home = homeDir()): Prefs {
  const next = { ...readPrefs(home) };
  if ('hideWhitespace' in patch) {
    next.hideWhitespace = patch.hideWhitespace === true;
  }
  if ('diffView' in patch) {
    next.diffView = patch.diffView === 'split' ? 'split' : 'unified';
  }
  // a layout patch changes only the sizes it has
  const layout = layoutOf({ ...next.layout, ...layoutOf(patch.layout) });
  if (layout) {
    next.layout = layout;
  }
  ensureDir(home, 0o700);
  writeFileAtomic(path.join(home, 'prefs.json'), JSON.stringify(next, null, 2) + '\n');
  return next;
}

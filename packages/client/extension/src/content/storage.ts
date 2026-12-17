// A content script can't read chrome.storage.local (it holds the token), so the service worker does it (store-call.ts).
import { extensionAlive } from './bridge.ts';
import type { StoreReply, StoreRequest } from '../store-call.ts';
import type { InitialUi } from '@once-upon-a-diff/panel/shell/overlay/index';

/** The panel's saved state for a PR, and whether it was hidden. */
export type StoredPanelUi = InitialUi;

/** The chrome.storage copy of prefs.json's Hide whitespace; dirty: changed while the bridge was down. */
export interface PrefsCopy {
  hideWhitespace?: boolean;
  dirty?: boolean;
}

/** The service worker's chrome.storage.local value for `key`; a rejection when the extension is gone or refuses the key. */
export async function readStore(key: string): Promise<unknown> {
  const reply: StoreReply | undefined = await chrome.runtime.sendMessage({
    type: 'store',
    op: 'get',
    key,
  } satisfies StoreRequest);
  if (!reply?.ok) {
    throw new Error('no answer from the store');
  }
  return reply.value;
}

/** Keeps `value` under `key` in the service worker's chrome.storage.local; a rejection as `readStore`. */
export async function writeStore(key: string, value: unknown): Promise<void> {
  const reply: StoreReply | undefined = await chrome.runtime.sendMessage({
    type: 'store',
    op: 'set',
    key,
    value,
  } satisfies StoreRequest);
  if (!reply?.ok) {
    throw new Error('no answer from the store');
  }
}

const panelUiKey = (prKey: string) => `ui:${prKey}`;

/** The panel's saved state for this PR: {n, all, collapsed, width, hidden, ...}, or {}. */
export async function loadPanelUi(prKey: string): Promise<StoredPanelUi> {
  if (!extensionAlive()) {
    return {};
  }
  try {
    return ((await readStore(panelUiKey(prKey))) as StoredPanelUi) || {};
  } catch {
    return {};
  }
}

export async function savePanelUi(prKey: string, panelUi: StoredPanelUi): Promise<void> {
  if (!extensionAlive()) {
    return;
  }
  try {
    await writeStore(panelUiKey(prKey), panelUi);
  } catch {
    /* extension reloaded */
  }
}

/** The chrome.storage copy of the bridge's prefs.json, for when the bridge is down. */
export async function loadPrefsCopy(): Promise<PrefsCopy | null> {
  if (!extensionAlive()) {
    return null;
  }
  try {
    return ((await readStore('prefs')) as PrefsCopy) || null;
  } catch {
    return null;
  }
}

export async function storePrefsCopy(value: PrefsCopy): Promise<void> {
  if (!extensionAlive()) {
    return;
  }
  try {
    await writeStore('prefs', value);
  } catch {
    /* extension reloaded */
  }
}

/** JSON values in this tab's sessionStorage; null when it's blocked or holds nothing. */
export const tabSession = {
  get: (key: string): unknown => {
    try {
      return JSON.parse(sessionStorage.getItem(key) as string); // JSON.parse(null) is null
    } catch {
      return null;
    }
  },
  set: (key: string, value: unknown): void => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage blocked */
    }
  },
};

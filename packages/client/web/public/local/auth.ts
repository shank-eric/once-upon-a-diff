// On a name a proxy forwards, the page hands the key to /auth/session once; the server sets an HttpOnly cookie and the key leaves the address bar.
// On the bridge's own address (no cookie) the page sends the key as a header on every call and saves it (saved-key.ts).
import { dropKeyFromAddress, forgetKey, saveKey, savedKey } from './saved-key.ts';

let cookie = false;
/** The key the page sends as a header: the link's, else the one saved by an earlier visit. */
let key = '';
/** The key came from storage and not from this link, so a refusal means it is stale. */
let fromStorage = false;

/** Closes an answer's body that is not read: left open, the request stays pending and the page never goes network-idle. */
const closeBody = (response: Response): Promise<void> | undefined => response.body?.cancel();

async function takeCookie(probe: string): Promise<boolean> {
  try {
    const response = await fetch('/auth/session', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    const answer: { cookie?: boolean } = await response.json().catch(() => ({}));
    if (response.ok && answer.cookie) {
      const check = await fetch(probe, { cache: 'no-store' });
      await closeBody(check);
      if (check.ok) {
        cookie = true;
        dropKeyFromAddress();
        return true;
      }
    }
  } catch {
    /* no cookie: the key still works as a header */
  }
  return false;
}

/** No cookie: the key goes as a header, and is saved only once the bridge takes it, so an old link cannot replace a good one. */
async function saveHeaderKey(probe: string): Promise<void> {
  try {
    const check = await fetch(probe, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}` },
    });
    await closeBody(check);
    if (check.ok && saveKey('board', key)) {
      dropKeyFromAddress();
    }
  } catch {
    /* the bridge did not answer: nothing is saved, and the key stays in the address */
  }
}

/** The key leaves the address bar only once a call has worked: by cookie alone where cookies are accepted, else with the saved key. */
export async function startAuth(fragmentKey: string, probe: string): Promise<void> {
  key = fragmentKey || savedKey('board');
  fromStorage = !fragmentKey && !!key;
  if (!key) {
    cookie = true;
    return;
  }
  if (fromStorage) {
    return;
  }
  if (await takeCookie(probe)) {
    return;
  }
  await saveHeaderKey(probe);
}

/** The header for an API call: the key, unless the cookie carries it. */
export const authHeader = (): Record<string, string> =>
  cookie || !key ? {} : { Authorization: `Bearer ${key}` };

/** A call came back 401: a key kept from an earlier visit is stale (the token changed), so forget it. */
export function keyRefused(): void {
  if (fromStorage) {
    forgetKey('board');
    key = '';
    fromStorage = false;
  }
}

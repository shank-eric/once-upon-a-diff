import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from './os.ts';
import { announceChange } from './change-signal.ts';

/** The it2 CLI: the setting's path, else the one in iTerm2's app folders, else `it2` on PATH when it answers. */
export function findIt2(configured: string | null): string | null {
  const candidates = [
    configured,
    path.join(os.homedir(), 'Applications/iTerm.app/Contents/Resources/utilities/it2'),
    '/Applications/iTerm.app/Contents/Resources/utilities/it2',
  ];
  return candidates.find((file): file is string => !!file && existsSync(file)) || null;
}

/** "/dev/ttys004", "\/dev\/ttys004" or "ttys004" as "ttys004". */
const ttyName = (tty: string | null | undefined) =>
  String(tty || '')
    .replace(/\\/g, '')
    .replace(/^\/dev\//, '');

/** The ttys (as "ttysNNN") an iTerm tab holds, from one `it2 session list`; none when it2 fails or says something odd. */
async function listTabTtys(it2: string): Promise<Set<string>> {
  const listing = await run(it2, ['session', 'list', '--json']);
  if (!listing) {
    return new Set();
  }
  let tabs: { id?: string; tty?: string }[];
  try {
    const parsed: unknown = JSON.parse(listing);
    // `null` or an object is valid JSON but not a list of tabs; one odd entry drops only itself
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    tabs = parsed.filter((tab) => tab && typeof tab === 'object');
  } catch {
    return new Set();
  }
  return new Set(tabs.filter((tab) => tab.id).map((tab) => ttyName(tab.tty)));
}

/** The ids of the sessions among `sessions` whose tty is one of `ttys`. */
const sessionsOn = (ttys: Set<string>, sessions: { session: string; tty: string | null }[]) =>
  new Set(
    sessions.filter((live) => live.tty && ttys.has(ttyName(live.tty))).map((live) => live.session),
  );

/** The ids of the sessions whose tty an iTerm tab holds (one `it2 session list`), so Open in iTerm and typing can reach them. */
export async function itermTabs(
  it2: string,
  sessions: { session: string; tty: string | null }[],
): Promise<Set<string>> {
  return sessionsOn(await listTabTtys(it2), sessions);
}

/** How old the kept tab list may be before a look is started in the background. */
const TABS_FRESH_MS = 2000;
/** How long the very first look is waited for: a hung it2 never holds a board build longer. */
const TABS_COLD_WAIT_MS = 1000;
interface KeptTabs {
  at: number;
  ttys: Set<string> | null;
  asking: Promise<void> | null;
}
const keptTabs = new Map<string, KeptTabs>();

/** Forgets the kept tab lists (a test that changes what it2 says and asks again at once). */
export const forgetItermTabs = (): void => keptTabs.clear();

const sameTtys = (first: Set<string>, second: Set<string>) =>
  first.size === second.size && [...first].every((tty) => second.has(tty));

/** Asks it2 once at a time, keeps the answer, and announces a change from what was kept. */
function lookTabs(it2: string, kept: KeptTabs, announceFirst: boolean): Promise<void> {
  kept.asking ??= listTabTtys(it2)
    .then((ttys) => {
      const changed = kept.ttys ? !sameTtys(kept.ttys, ttys) : announceFirst;
      kept.ttys = ttys;
      kept.at = Date.now();
      if (changed) {
        announceChange();
      }
    })
    .finally(() => {
      kept.asking = null;
    });
  return kept.asking;
}

export async function keptItermTabs(
  it2: string,
  sessions: { session: string; tty: string | null }[],
): Promise<Set<string>> {
  let kept = keptTabs.get(it2);
  if (!kept) {
    kept = { at: 0, ttys: null, asking: null };
    keptTabs.set(it2, kept);
  }
  if (!kept.ttys) {
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TABS_COLD_WAIT_MS);
    });
    await Promise.race([lookTabs(it2, kept, false), slow]);
    clearTimeout(timer);
    if (!kept.ttys) {
      // it2 was slower than the wait: the answer, when it comes, is news to the board
      void kept.asking?.then(announceChange);
    }
  } else if (Date.now() - kept.at >= TABS_FRESH_MS) {
    void lookTabs(it2, kept, false);
  }
  return sessionsOn(kept.ttys ?? new Set(), sessions);
}

/** `it2 app activate` can't take the front from the app you are in, so this asks LaunchServices as a Dock click does */
async function raiseIterm(it2: string): Promise<void> {
  const opened = await run('open', ['-a', 'iTerm']);
  if (opened === null) {
    await run(it2, ['app', 'activate']);
  }
}

/** The iTerm session id of the tab whose tty this is (from `it2 session list`), or null. */
async function tabOf(
  it2: string,
  tty: string | null,
): Promise<{ id: string; window_id?: string } | null> {
  if (!tty) {
    return null;
  }
  const listing = await run(it2, ['session', 'list', '--json']);
  try {
    const tabs: { id?: string; tty?: string; window_id?: string }[] = JSON.parse(listing || '[]');
    const tab = tabs.find((candidate) => candidate?.tty && ttyName(candidate.tty) === ttyName(tty));
    return tab?.id ? { id: tab.id, window_id: tab.window_id } : null;
  } catch {
    return null;
  }
}

/** The text is built by the bridge, never taken from the page. */
export async function typeLine(
  it2: string,
  tty: string | null,
  text: string,
): Promise<string | null> {
  const tab = await tabOf(it2, tty);
  if (!tab) {
    return 'no iTerm tab for that session';
  }
  return (await run(it2, ['session', 'run', text, '--session', tab.id])) === null
    ? 'iTerm could not type into the tab'
    : null;
}

export async function focusTab(
  it2: string,
  tty: string | null,
  raise: (it2: string) => Promise<void> = raiseIterm,
): Promise<string | null> {
  if (!tty) {
    return 'the session has no terminal';
  }
  const listing = await run(it2, ['session', 'list', '--json']);
  if (listing === null) {
    return 'iTerm did not answer';
  }
  let tabs: { id?: string; tty?: string; window_id?: string }[] = [];
  try {
    tabs = JSON.parse(listing);
  } catch {
    return 'iTerm did not answer';
  }
  if (!Array.isArray(tabs)) {
    return 'iTerm did not answer';
  }
  const tab = tabs.find((candidate) => candidate?.tty && ttyName(candidate.tty) === ttyName(tty));
  if (!tab?.id) {
    return 'no iTerm tab for that session';
  }
  if (tab.window_id) {
    // the window first, so the tab selected next is in front; a failure here leaves the tab selection to do it
    await run(it2, ['window', 'focus', tab.window_id]);
  }
  if ((await run(it2, ['session', 'focus', tab.id])) === null) {
    return 'iTerm could not select the tab';
  }
  // raising the app is last: the tab is already selected if this one fails
  await raise(it2);
  return null;
}

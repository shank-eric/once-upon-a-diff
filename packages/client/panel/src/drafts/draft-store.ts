/*
 * What the drafted comments' part keeps between draws (draft-model.ts works it out, draft-views.ts draws it, draft-events.ts
 * changes it): the bridge's rows, each comment's model, the Copy labels and their timers. One object, made once per panel.
 */
import type { DraftAction, DraftFix, DraftRow } from '@once-upon-a-diff/contracts/types';
import type { Side } from '@once-upon-a-diff/terms/line-refs';

// kept across panel re-renders on this page: a failed Add to my review, and adds already settled
export const reviewErrors = new Map<string, string>();
export const settling = new Set<string>();

/** What a comment's state line says (data, not nodes: the view draws it each time). */
export type Line =
  | { kind: 'dismissed' }
  | { kind: 'fix'; fix: DraftFix }
  | { kind: 'posted'; link: string | null }
  | { kind: 'pending'; link: string | null }
  | {
      kind: 'added';
      path: string;
      line: number | string;
      rel: string | null;
      side: Side | undefined;
      link: string | null;
      reload: boolean;
    }
  | { kind: 'unmapped' }
  | { kind: 'stale' }
  | { kind: 'carried' }
  | { kind: 'notposted' }
  | { kind: 'error'; error: string };

export interface Button {
  action: DraftAction;
  label: string;
  title: string;
}

/** One comment as render() worked it out: how it shows, its buttons, and its state line (and what the element still holds). */
export interface Model {
  classes: string;
  hidden: boolean;
  /** shown under the comment, or null for hidden */
  line: Line | null;
  /** what the state line holds: its last content stays when it is hidden, as the old element's did */
  content: Line | null;
  buttons: Button[];
}

export interface Toggles {
  script: number | null;
  posted: number;
  dismissed: number;
  loadError: string | null;
}

export const keyOf = (step: number, index: number) => `${step}:${index}`;

export function createDraftStore() {
  return {
    rows: [] as DraftRow[],
    loadError: null as string | null,
    loadedAt: 0,
    answered: false, // the bridge has said what's become of each draft at least once
    alive: true,
    models: new Map<string, Model>(),
    adding: new Set<string>(), // `${step}:${index}:${action}` for an Add that is out
    summary: '',
    toggles: null as Toggles | null,
    scriptText: null as string | null, // the script, shown to copy by hand when the clipboard said no
    copied: new Map<string, string>(), // a Copy button's label while it says how it went
    copyTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    // the key of each drawn comment, as the rows had it when the panel first drew it: rows are reloaded with the story on
    // disk, which may have another draft at that place by now, and an action must name the one on screen
    drawnKeys: new WeakMap<object, string>(),
  };
}

export type DraftStore = ReturnType<typeof createDraftStore>;

/** The body is drawn again for a step: what the old comments' elements held is gone, and the new ones start as drafts. */
export function resetStore(store: DraftStore) {
  store.models = new Map();
  store.adding = new Set();
  store.summary = '';
  store.toggles = null;
  store.scriptText = null;
  store.copied.clear();
  for (const timer of store.copyTimers.values()) {
    clearTimeout(timer);
  }
  store.copyTimers.clear();
}

import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import { toSide } from '@once-upon-a-diff/terms/line-refs';
import { bestMatch, isGeneral, type CommentLike } from './draft-match.ts';

/** A dismissal (or an Add to my review) the bridge keeps for a draft. */
export interface MarkEntry {
  path: string;
  line: number;
  body: string;
  at: string;
  side?: 'L' | 'R';
  url?: string | null;
  started?: boolean;
}

/** drafts.json: the reviewer's own calls on the story's drafts. */
export interface DraftMarks {
  dismissed: MarkEntry[];
  added: MarkEntry[];
}

const DRAFTS = 'drafts.json';
const file = (home: string, key: string) => stateFile(home, key, DRAFTS);
const EMPTY = (): DraftMarks => ({ dismissed: [], added: [] });
export function readMarks(home: string, key: string): DraftMarks {
  return { ...EMPTY(), ...readJson<Partial<DraftMarks>>(file(home, key), {}) };
}
function writeMarks(home: string, key: string, marks: DraftMarks): void {
  writeJsonAtomic(stateFileToWrite(home, key, DRAFTS), marks);
}

const entryOf = (draft: CommentLike): MarkEntry => ({
  path: draft.path || '',
  line: Number(draft.line) || 0,
  body: String(draft.body || ''),
  at: new Date().toISOString(),
});
const sameAs = (entry: CommentLike) => (e: CommentLike) =>
  bestMatch(entry, [{ ...e, path: isGeneral(e) ? null : e.path }]) !== null;

/** action: dismiss | restore | settle (drop an `added` mark once it's confirmed), for one draft {path, line, body}. */
export function mark(home: string, key: string, action: string, draft: CommentLike): DraftMarks {
  const marks = readMarks(home, key);
  const entry = entryOf(draft);
  const same = sameAs(entry);
  const drop = (list: MarkEntry[]) => list.filter((e) => !same(e));
  if (action === 'dismiss') {
    marks.dismissed = [...drop(marks.dismissed), entry];
  } else if (action === 'restore') {
    marks.dismissed = drop(marks.dismissed);
  } else if (action === 'settle') {
    marks.added = drop(marks.added);
  } else {
    throw Object.assign(new Error('action must be dismiss, restore or settle'), {
      status: 400,
    });
  }
  writeMarks(home, key, marks);
  return marks;
}

/** The `added` mark for a draft, if Add to my review already put it in their pending review. */
export const addedMark = (marks: DraftMarks, draft: CommentLike): MarkEntry | null =>
  (marks.added || []).find(sameAs(entryOf(draft))) || null;

/** Add to my review worked: remember it until the page, or gh after a reload, shows it. */
export function noteAdded(
  home: string,
  key: string,
  draft: CommentLike & { side?: string },
  added: { url?: string | null; started?: boolean } = {},
): MarkEntry {
  const marks = readMarks(home, key);
  const entry: MarkEntry = {
    ...entryOf(draft),
    side: toSide(draft.side),
    url: added.url || null,
    started: !!added.started,
  };
  marks.added = [...marks.added.filter((e) => !sameAs(entry)(e)), entry];
  writeMarks(home, key, marks);
  return entry;
}

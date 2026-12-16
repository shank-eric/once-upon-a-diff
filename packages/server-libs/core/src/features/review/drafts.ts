/**
 * What's become of each drafted comment: posted on GitHub, waiting in the
 * reviewer's pending review, dismissed by them, or still a draft.
 *
 * Posted and pending come from read-only host calls (as the logged-in gh
 * user, with GITHUB_TOKEN unset when config.json asks for it), cached for
 * 60s: the reviewer's posted review comments, their general PR comments,
 * and what is in their pending (unsubmitted) review. A draft matches a comment of theirs on the same file within 3 lines (or a
 * general draft a general comment) whose text is at least 0.75 similar, since
 * a draft is often edited before it's posted.
 *
 * "Dismiss" / "Restore" is the reviewer's call, kept by
 * the bridge in <home>/state/<key>/drafts.json, where the key is the PR (so a
 * re-rendered or regenerated story keeps them) or the local story's id.
 * Dismissals match by path, line and text too, so a regenerated story doesn't
 * suggest the same comment again. Nothing is ever written to GitHub here.
 *
 * "Add to my review" (review.ts, the one write to GitHub) leaves an `added`
 * mark here too: GitHub doesn't redraw an open Files changed page for it, so
 * the panel shows the draft as added until a reload, a match from gh or the
 * page itself confirms it. A confirmed mark is dropped ("settle").
 */
import { GITHUB_WINDOWS } from '@once-upon-a-diff/foundation/github-windows';
import { github as host } from '@once-upon-a-diff/foundation/gh';
import { prKey } from '@once-upon-a-diff/terms/ids';
import { stateKeyOf } from '@once-upon-a-diff/stories/meta';
import type { GithubComment } from '@once-upon-a-diff/adapters/host-types';
import type { Chapter, DraftRow, LocalNote, StoryData } from '@once-upon-a-diff/contracts/types';
import type { StoryStore } from '@once-upon-a-diff/stories/store';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { fixState } from '@once-upon-a-diff/terms/fix-notes';
import { bestMatch, draftKey, isGeneral } from './draft-match.ts';
import { readMarks, type DraftMarks, type MarkEntry } from './draft-marks.ts';

export { draftKey, similarity, bestMatch, type CommentLike } from './draft-match.ts';
export { addedMark, mark, noteAdded, readMarks } from './draft-marks.ts';
export type { DraftMarks, MarkEntry } from './draft-marks.ts';
export type { GithubComment };

const TTL_MS = GITHUB_WINDOWS.draftComments;

let login: string | null = null;
let loginFailedAt = 0;
const LOGIN_RETRY_MS = GITHUB_WINDOWS.loginRetry;

/**
 * The gh user's login, kept once known. Null when gh can't say; a failure isn't tried again for a
 * minute, so a poll doesn't wait on gh each time.
 */
export async function ghLogin(): Promise<string | null> {
  if (login) {
    return login;
  }
  if (Date.now() - loginFailedAt < LOGIN_RETRY_MS) {
    return null;
  }
  try {
    login = await host.viewer();
  } catch {
    loginFailedAt = Date.now();
  }
  return login;
}

const cache = new Map<
  string,
  { at: number; value: { login: string; comments: GithubComment[] } }
>();
/** The gh user's comments on a PR: [{state: 'posted'|'pending', path, line, body, url}], cached 60s. */
async function githubComments(
  repo: string,
  number: number | string,
): Promise<{ login: string; comments: GithubComment[] }> {
  const key = prKey(repo, number);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return hit.value;
  }
  if (!login) {
    login = await host.viewer();
  }
  const comments = await host.reviewerComments(repo, Number(number), login);
  const value = { login: login as string, comments };
  cache.set(key, { at: Date.now(), value });
  return value;
}
export const clearCache = () => {
  cache.clear();
  login = null;
  loginFailedAt = 0;
};
/** Drop one PR's cached comments, e.g. right after adding one to the pending review. */
export const forgetComments = (repo: string, number: number | string): void => {
  cache.delete(prKey(repo, number));
};

const asPosted = (list: MarkEntry[]) =>
  list.map((e) => ({ ...e, path: isGeneral(e) ? null : e.path }));

const addedRow = (add: Pick<MarkEntry, 'at' | 'url' | 'started'> | null): DraftRow['added'] =>
  add ? { at: add.at, url: add.url || null, started: !!add.started } : null;

/** A draft that Add to fix before push made into a note, and how far that note has got (../inbox/fixes.ts). */
const fixRow = (note: LocalNote | null | undefined): DraftRow['fix'] =>
  note
    ? {
        id: note.id,
        done: !!note.done,
        path: note.path,
        side: note.side,
        line: note.line,
        state: fixState(note),
        sent_to: note.sent ? note.sent.to : null,
        sha: note.fixed ? note.fixed.sha : null,
      }
    : null;

/**
 * Status of every draft in the story's chapters:
 * [{chapter, index, key, status: 'draft'|'posted'|'pending', dismissed, source, url, score, added, fix}]
 * added is {at, url, started} while an Add to my review is waiting to show on the page, else null.
 * fix is {id, done, path, side, line}, the fix-before-push note a local story's draft became, else null.
 */
function draftStatus(
  chapters: Pick<Chapter, 'comments'>[],
  marks: DraftMarks,
  github: { comments: GithubComment[] } | null = null,
  notes: LocalNote[] | null = null,
): DraftRow[] {
  const out: DraftRow[] = [];
  chapters.forEach((chapter, chapterIndex) =>
    (chapter.comments || []).forEach((comment, i) => {
      const draft = {
        path: comment.path || '',
        line: Number(comment.line) || 0,
        body: comment.body || '',
      };
      const row: DraftRow = {
        chapter: chapterIndex + 1,
        index: i,
        key: draftKey(draft),
        status: 'draft',
        dismissed: !!bestMatch(draft, asPosted(marks.dismissed)),
        source: null,
        url: null,
        score: null,
      };
      row.added = addedRow(bestMatch(draft, asPosted(marks.added || [])));
      row.fix = fixRow(notes ? notes.find((note) => note.draft === row.key) : null);
      const auto = github ? bestMatch(draft, github.comments) : null;
      if (auto) {
        Object.assign(row, {
          status: auto.state,
          source: 'github',
          url: auto.url,
          score: Math.round(auto.score * 100) / 100,
        });
      }
      out.push(row);
    }),
  );
  return out;
}

/**
 * Every draft's state for one story, as the panel's Draft comments and
 * `once-upon drafts` both show it: the reviewer's marks, what gh finds on
 * the PR, and the fix-before-push notes its drafts became.
 * A gh failure comes back as `error` with the rest still filled in.
 */
export async function draftsOf(home: string, stories: StoryStore, id: string, meta: StoryMeta) {
  const { chapters } = stories.load(id) as StoryData; // the story's routes found it first
  let github: { login: string; comments: GithubComment[] } | null = null;
  let error: string | null = null;
  if (meta.kind === 'github' && meta.repo && meta.number) {
    try {
      github = await githubComments(meta.repo, meta.number);
    } catch (e) {
      error = `couldn't read the PR's comments with gh: ${(e as Error).message}`;
    }
  }
  const notes = stories.readState<LocalNote[]>(id, 'notes.json', []);
  return {
    chapters,
    rows: draftStatus(chapters, readMarks(home, stateKeyOf(id, meta)), github, notes),
    login: github ? github.login : null,
    error,
  };
}

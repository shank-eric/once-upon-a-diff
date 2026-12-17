// The request has no `event`, so GitHub keeps the review PENDING until the reviewer submits it on GitHub.
// The comments go in as JSON on stdin through a quoted heredoc, so nothing in a path or a body reaches the shell.
import type { DraftComment, DraftRow } from '@once-upon-a-diff/contracts/types';

/** What the script reads of the bridge's row for a draft (added and fix only for whether they're there). */
export type ScriptRow = Pick<DraftRow, 'chapter' | 'index'> & {
  status?: string;
  dismissed?: boolean;
  added?: unknown;
  fix?: unknown;
};

/** One comment in the review: GitHub's names for the sides. */
export interface ScriptComment {
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  body: string;
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const END = 'ONCE_UPON_REVIEW_JSON';

/** Is it in their pending review already (Add to my review, or gh found it there)? */
const inPendingReview = (row: ScriptRow | undefined) =>
  !!row && !row.dismissed && !row.fix && (!!row.added || row.status === 'pending');
/** Does the panel show it as a draft still to post? The same call as draftView's 'draft'. */
const stillDraft = (row: ScriptRow | undefined) =>
  !row ||
  (!row.dismissed && !row.fix && !row.added && row.status !== 'posted' && row.status !== 'pending');

/** General drafts (no line) are left out for Copy. */
export function scriptDrafts(
  chapters: { comments?: (Omit<Partial<DraftComment>, 'side'> & { side?: string })[] }[],
  rows: ScriptRow[],
): { comments: ScriptComment[]; general: number; inReview: number } {
  const byKey = new Map(rows.map((row) => [`${row.chapter}:${row.index}`, row]));
  const out = { comments: [] as ScriptComment[], general: 0, inReview: 0 };
  chapters.forEach((chapter, chapterIndex) =>
    (chapter.comments || []).forEach((comment, index) => {
      const row = byKey.get(`${chapterIndex + 1}:${index}`);
      if (inPendingReview(row)) {
        out.inReview++;
      }
      const body = String(comment.body || '').trim();
      if (!stillDraft(row) || !body) {
        return;
      }
      const line = Number(comment.line);
      if (!comment.path || !(line > 0) || /^\(/.test(comment.path)) {
        out.general++;
        return;
      }
      out.comments.push({
        path: comment.path,
        line,
        side: comment.side === 'L' ? 'LEFT' : 'RIGHT',
        body,
      });
    }),
  );
  return out;
}

function scriptNotes({
  repo,
  number,
  count,
  general,
  inReview,
}: {
  repo: string | null;
  number: number | null;
  count: number;
  general: number;
  inReview: number;
}): string[] {
  const drafted = count === 1 ? '1 drafted comment' : `${count} drafted comments`;
  const notes = [
    `# Once Upon a Diff: ${drafted} on ${repo}#${number}, as one pending review.`,
    "# It starts a review in your name and doesn't submit it: nobody else sees it until you submit it on GitHub.",
    '# GitHub allows one pending review per PR, so this fails if you already have one.',
  ];
  if (inReview) {
    notes.push(
      `# You do: ${inReview === 1 ? '1 draft is' : `${inReview} drafts are`} in it already. Submit or delete it first, or use Add to my review in the panel for these.`,
    );
  }
  if (general) {
    notes.push(
      `# Left out: ${general === 1 ? '1 general comment with no line. Copy it' : `${general} general comments with no line. Copy them`} from the panel.`,
    );
  }
  return notes;
}

/** Runs in a subshell, so its `unset GITHUB_TOKEN` doesn't touch the reviewer's own shell. */
export function reviewScript({
  repo,
  number,
  comments,
  general = 0,
  inReview = 0,
}: {
  repo: string | null;
  number: number | null;
  comments: ScriptComment[];
  general?: number;
  inReview?: number;
}): string {
  if (
    !REPO_RE.test(String(repo || '')) ||
    !Number.isInteger(Number(number)) ||
    Number(number) < 1
  ) {
    throw new Error('the story has no PR to add a review to');
  }
  const payload = JSON.stringify({ comments }, null, 2);
  const notes = scriptNotes({ repo, number, count: comments.length, general, inReview });
  return [
    ...notes,
    '(',
    `  [ "$(jq -r '.gh_unset_github_token // false' "\${ONCE_UPON_HOME:-$HOME/.once-upon}/config.json" 2>/dev/null)" = true ] && unset GITHUB_TOKEN`,
    `  gh api --method POST repos/${repo}/pulls/${Number(number)}/reviews --input - --jq '"Pending review started: " + .html_url' <<'${END}'`,
    payload,
    END,
    ')',
    '',
  ].join('\n');
}

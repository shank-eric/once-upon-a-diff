/*
 * pr-draft: a session hands over the title and body for a local story's PR, for the page's Create pull request
 * button (core/src/features/publishing/pull-request.ts). It only saves them: the reviewer pushes and opens the PR from the page.
 */
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { PR_DRAFT_FILE } from '@once-upon-a-diff/stories/pr-draft';
import { out, raw } from '../output.ts';
import { bodyText, given } from '../options.ts';
import type { PrDraft } from '@once-upon-a-diff/contracts/types';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';

const USAGE =
  'usage: once-upon pr-draft --story ID --title T (--body-file F | --body TEXT) [--base BRANCH]';
const MAX_TITLE = 256;
const MAX_BODY = 65536; // GitHub's own limit on a PR body

const SHOW_USAGE = 'usage: once-upon pr-draft --story ID --show [--title | --body]';

/** `--show`: print the saved title and body (or just one, exactly as saved) and write nothing. */
function showDraft(home: string, opts: CliOpts) {
  const id = given(opts.story);
  const only = (flag: string) => opts[flag] === true;
  const asked = [only('title'), only('body')];
  const writes = ['title', 'body', 'body-file', 'base'].some(
    (flag) => opts[flag] !== undefined && !only(flag),
  );
  if (!id || writes || (asked[0] && asked[1])) {
    throw new Error(SHOW_USAGE);
  }
  const store = new StoryStore({ home });
  const dir = store.dirOf(id);
  if (!dir) {
    throw new Error(`no story ${id} (once-upon list shows them)`);
  }
  if (readMeta(dir).kind !== 'local') {
    throw new Error(`${id} is a PR story: it has no PR text of its own`);
  }
  const draft = store.readState<PrDraft | null>(id, PR_DRAFT_FILE, null);
  if (!draft) {
    throw new Error(
      `no PR text for ${id} (once-upon pr-draft --story ${id} --title T --body-file F)`,
    );
  }
  if (asked[0]) {
    raw(draft.title);
  } else if (asked[1]) {
    raw(draft.body);
  } else {
    raw(`${draft.title}\n\n${draft.body}\n`);
  }
}

function prDraft(home: string, _cfg: Config, opts: CliOpts) {
  if (opts.show === true) {
    return showDraft(home, opts);
  }
  const id = given(opts.story);
  const title = given(opts.title)?.trim();
  if (!id || !title) {
    throw new Error(USAGE);
  }
  const store = new StoryStore({ home });
  const dir = store.dirOf(id);
  if (!dir) {
    throw new Error(`no story ${id} (once-upon list shows them)`);
  }
  if (readMeta(dir).kind !== 'local') {
    throw new Error(`${id} is a PR story: it already has its pull request`);
  }
  const text = bodyText(opts);
  if (text === null) {
    throw new Error(USAGE);
  }
  const body = text.trim();
  if (title.length > MAX_TITLE) {
    throw new Error(`the title is ${title.length} characters; keep it under ${MAX_TITLE}`);
  }
  if (body.length > MAX_BODY) {
    throw new Error(`the body is ${body.length} characters; GitHub takes at most ${MAX_BODY}`);
  }
  const draft: PrDraft = { title, body, base: given(opts.base), at: new Date().toISOString() };
  store.writeState(id, PR_DRAFT_FILE, draft);
  out(
    `Saved the PR title and body for ${id}. The story page's Create pull request button uses them; the reviewer pushes and opens the PR from there.`,
  );
}

export const pullRequestCommands: Command[] = [
  {
    name: 'pr-draft',
    usage: [
      '  once-upon pr-draft --story ID --show [--title | --body]        print the saved PR title and body (or one of them, as saved), to pipe to pbcopy',
      '  once-upon pr-draft --story ID --title T (--body-file F | --body TEXT) [--base BRANCH]',
      "                                                                 hand over a local story's PR title and body for the page's",
      '                                                                 Create pull request button (--body-file - reads stdin)',
    ],
    run: prDraft,
  },
];

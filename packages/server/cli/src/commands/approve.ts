/*
 * `once-upon approve ID [--undo]`: approve a local story from a session, for when you have said "approved" in
 * conversation. The same thing the story page's Approve button does (core/src/features/review/approve.ts), in-process: it approves
 * the story at its head as it is now, marks it reviewed, and appends the `approved` event a listening session hears.
 * --undo clears the approval (and says so when there was none: it writes nothing then).
 */
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta, storyRepo } from '@once-upon-a-diff/stories/meta';
import { refreshLocal } from '@once-upon-a-diff/stories/local-diff';
import { approveStory, clearApproval } from '@once-upon-a-diff/core/features/review/approve';
import { rememberOrigin } from '@once-upon-a-diff/core/features/review/approve-on-push';
import { finishStoryRuns } from '@once-upon-a-diff/core/features/review/approve-runs';
import { localStory } from '@once-upon-a-diff/core/features/review/story-lists';
import { out, err } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import type { LocalMeta } from '@once-upon-a-diff/stories/types';
import { shortSha } from '@once-upon-a-diff/terms/text';

const USAGE = 'usage: once-upon approve ID [--undo]';

type Found = { stories: StoryStore; id: string; dir: string; title: string };

function undoApproval(home: string, found: Found) {
  const { stories, id, title } = found;
  // false when there was no approval to clear (a shipped story's approval is ended by the background check, which marks it `pr` or `delivered`)
  const cleared = clearApproval(stories, id);
  rememberOrigin({ home, stories }, id);
  return out(`${id} ${cleared ? 'approval cleared' : 'has no approval to clear'}: ${title}`);
}

function approvalOf(id: string, title: string, meta: LocalMeta, headOid: string) {
  return {
    id,
    ref: { story: id, kind: 'local' as const, title, repo: storyRepo(meta) },
    branch: meta.branch || null,
    checkout: meta.repo_path || null,
    base: meta.base || null,
    headOid,
    baseOid: meta.base_oid || null,
  };
}

function approveAtHead(home: string, found: Found) {
  const { stories, id, dir, title } = found;
  const meta = refreshLocal(dir, readMeta(dir) as LocalMeta);
  if (!meta.head_oid) {
    throw new Error(`${id} has no head yet: open its page once, or rebuild it`);
  }
  const added = approveStory(stories, new Inbox(home), approvalOf(id, title, meta, meta.head_oid));
  // the card's story run is done once you have approved (not on a second click at the same head)
  const finished = added
    ? finishStoryRuns(
        home,
        { repo: storyRepo(meta), branch: meta.branch || null, id },
        meta.head_oid,
        (line) => err(line + '\n'),
      )
    : 0;
  return out(
    `${id} ${added ? 'approved' : 'already approved'} at ${shortSha(meta.head_oid)}: ${title}` +
      (finished ? ` (${finished} story run${finished === 1 ? '' : 's'} finished)` : ''),
  );
}

function approve(home: string, cfg: Config, opts: CliOpts) {
  // `--undo ID` reads ID as the flag's value, so take it from there too
  const id = (opts._ || [])[0] ?? (typeof opts.undo === 'string' ? opts.undo : undefined);
  if (!id) {
    throw new Error(USAGE);
  }
  const stories = new StoryStore({ home });
  const story = localStory(stories, id);
  const dir = stories.dirOf(id);
  if (!story || !dir) {
    throw new Error(`no local story ${id} (once-upon list shows them)`);
  }
  const found = { stories, id, dir, title: story.title };
  return opts.undo ? undoApproval(home, found) : approveAtHead(home, found);
}

export const approveCommands: Command[] = [
  {
    name: 'approve',
    usage: [
      '  once-upon approve ID [--undo]                                                   approve a local story at its head (ready to ship; a listening session hears it), or --undo',
    ],
    run: approve,
  },
];

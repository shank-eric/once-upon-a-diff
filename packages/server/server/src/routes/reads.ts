/*
 * What the reviewer has read, per chapter, with the commit current at the
 * time (POST), and what changed after they read each chapter (GET).
 */
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { readMeta, stateKeyOf } from '@once-upon-a-diff/stories/meta';
import {
  currentHead,
  changesSince,
  liveRange,
} from '@once-upon-a-diff/core/features/review/freshness';
import {
  readReads,
  noteRead,
  sinceOf,
  readSha,
  changedSinceRead,
} from '@once-upon-a-diff/stories/reads';
import { SHA_RE, shortSha } from '@once-upon-a-diff/terms/text';
import { sinceReadView } from '@once-upon-a-diff/core/features/review/since-read';
import { localOnly } from './story-guards.ts';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { StoryData } from '@once-upon-a-diff/contracts/types';
import type { FileChange } from '@once-upon-a-diff/core/features/review/freshness';
import type { ServedStory, StoryMeta } from '@once-upon-a-diff/stories/types';
import type { App, Call, StoryRoute } from '../types.ts';

type ReadBody = ReturnType<typeof parseBody<'readNote'>>;

/** The PR's head: the panel says what it saw, else ask gh (read-only, cached 60s); a local story's is its head commit. */
async function headOf(body: ReadBody, now: StoryMeta): Promise<string | null> {
  let head = SHA_RE.test(body.head_sha || '') ? (body.head_sha as string) : null;
  if (!head && now.kind === 'github' && now.repo && now.number) {
    try {
      head = await currentHead(now.repo, now.number);
    } catch {
      head = null;
    }
  }
  return head || now.head_oid || null;
}

async function noteChapterRead(
  app: App,
  { key, data, now }: { key: string; data: StoryData; now: StoryMeta },
  body: ReadBody,
) {
  const chapterKey = body.chapter;
  const chapter = data.chapters.find((candidate) => candidate.key === chapterKey);
  if (!chapter) {
    throw new HttpError(404, 'no chapter with that key');
  }
  const head = await headOf(body, now);
  const record = noteRead(app.home, key, chapterKey as string, {
    head_sha: head,
    story_head: now.head_oid || head,
    base_sha: now.kind === 'local' ? now.base_oid : null,
    reason: body.reason as string,
    title: chapter.title,
    step: body.step,
    seconds: body.seconds ?? null,
  });
  return { chapter: chapterKey, ...record };
}

/** Where the story's branch is now: a pinned local story's changes are measured against it, not its told head. */
const liveHead = (now: StoryMeta) =>
  (now.kind === 'local' ? liveRange(now).head : now.head_oid) || null;

/** What changed after they read each chapter: one compare per commit they read at (gh, cached; or git for a local story). */
async function compareReads(now: StoryMeta, readsByChapter: ReturnType<typeof readReads>) {
  const changes = new Map<string, Map<string, FileChange>>();
  let error: string | null = null;
  const bases = new Map<string, string | null>(); // the base a local story's read was made over, by its head
  for (const read of Object.values(readsByChapter)) {
    const sha = readSha(read);
    if (sha && !bases.get(sha)) {
      bases.set(sha, read.base_sha || null);
    }
  }
  for (const [sha, thenBase] of bases) {
    try {
      changes.set(sha, await changesSince(now, sha, thenBase));
    } catch (e) {
      error = `couldn't compare ${shortSha(sha)} with the story's head: ${(e as Error).message}`;
    }
  }
  return { changes, error };
}

async function reads({ app, req, body: raw, send }: Call, story: ServedStory) {
  const key = stateKeyOf(story.id, story.meta);
  const data = app.stories.load(story.id) as StoryData;
  const now = story.meta.kind === 'local' ? readMeta(story.dir) : story.meta; // load() follows a local story's branch
  if (req.method === 'POST') {
    return send(200, await noteChapterRead(app, { key, data, now }, parseBody('readNote', raw)));
  }
  const readsByChapter = readReads(app.home, key);
  const { changes, error } = await compareReads(now, readsByChapter);
  return send(200, {
    reads: readsByChapter,
    since: sinceOf(readsByChapter, data.chapters, now.head_oid || null),
    story_head: now.head_oid || null,
    ...changedSinceRead(data.chapters, readsByChapter, changes, liveHead(now)),
    error,
  });
}

/** What changed in the branch's own commits since the reading stopped, for the local page's "since you read it" view. */
function sinceRead({ app, send }: Call, story: ServedStory) {
  localOnly(story, "GitHub shows a PR story's newer commits");
  const key = stateKeyOf(story.id, story.meta);
  const data = app.stories.load(story.id) as StoryData;
  const now = readMeta(story.dir);
  const readsByChapter = readReads(app.home, key);
  const since = sinceOf(readsByChapter, data.chapters, now.told_head_oid || now.head_oid || null);
  // the read's own base only: the told base is the new one after a retell, and the core finds the old one from the head
  const readBase = since.chapter ? readsByChapter[since.chapter]?.base_sha : null;
  return send(200, sinceReadView(now, since.since_sha, readBase || null));
}

export const readRoutes: StoryRoute[] = [
  { route: ROUTES.readRead, handle: reads },
  { route: ROUTES.readNote, handle: reads },
  { route: ROUTES.sinceRead, handle: sinceRead },
];

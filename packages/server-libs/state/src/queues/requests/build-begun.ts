/** The request a session files when it builds a PR's story by itself, already claimed. */
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { SHA_RE, sameSha } from '@once-upon-a-diff/terms/text';
import { prUrl } from '@once-upon-a-diff/terms/github-urls';
import type { Build } from '@once-upon-a-diff/contracts/files/schemas';

/** The story a session builds by itself, as `begin` is told of it. */
export interface BegunStory {
  id: string;
  dir: string | null;
  head_oid?: string | null;
}

/**
 * What a started build asks of its story: an update when the PR's head moved past the story's, else a rebuild of it (an
 * update at the same head would never be finished by a republish, and a rebuild is finished by any publish).
 */
function askedOf(story: BegunStory | null, head: string | null): Partial<Build> {
  if (!story) {
    return {};
  }
  const told = story.head_oid || null;
  const moved = !!(told && SHA_RE.test(told) && head && !sameSha(head, told));
  if (moved) {
    return { mode: 'update', base_sha: told as string, story: story.id };
  }
  return {
    mode: 'rebuild',
    story: story.id,
    kind: 'github',
    told_from: told,
    story_dir: story.dir,
  };
}

/** A new request filed already claimed, for a session that builds the PR's story by itself. */
export function begunRecord(
  repo: string,
  prNumber: number,
  { story, head }: { story: BegunStory | null; head: string | null },
  stamp: { claimed_by: string; claimed_at: string },
): Build {
  return {
    id: newId('b'),
    repo,
    number: prNumber,
    url: prUrl(repo, prNumber),
    requested_at: stamp.claimed_at,
    status: 'pending',
    ...askedOf(story, head),
    ...stamp,
  };
}

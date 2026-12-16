/**
 * Build requests: "there's no story for this PR yet, please write one", "bring
 * it up to the PR's latest commit" (mode 'update'), and "tell it again"
 * (mode 'rebuild', or 'rebuild_from' with from_step: stories/src/rebuild.ts).
 *
 * The extension's Build story button posts {repo, number, url, requested_at}.
 * The bridge keeps the request in <home>/builds.json, the one record of it:
 * `once-upon wait` hands queued ones to a Claude session as `build_request`
 * entries, and every tab on that PR shows Queued or Building. A request is
 * finished by its story turning up (`once-upon publish`, or a status call
 * that notices the story), or by `once-upon done <id>`. A rebuild is finished
 * only by publishing the story again (publish, or `once-upon local` for a
 * local story), since the story was there all along.
 *
 * A PR has one request at a time (key owner/repo#N), whatever its mode. A local
 * story's rebuild is keyed by the story (story:<id>). A rebuild goes to the
 * story's own listener (`wait --story`) while one that takes build requests is
 * live, else to the repo's, as its questions do.
 */

import { prKey, storyBuildKey } from '@once-upon-a-diff/terms/ids';
import type { Build } from '@once-upon-a-diff/contracts/files/schemas';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';
import { BuildStore } from './build-store.ts';
import {
  askRecord,
  checkedRebuild,
  checkedStoryUpdate,
  pendingOrNewId,
  isUpdateAsk,
  rebuildRecord,
  storyUpdateRecord,
  type BuildAsk,
  type RebuildRequest,
  type StoryUpdateRequest,
} from './build-asks.ts';
import { begunRecord, type BegunStory } from './build-begun.ts';
import { checkedPr, storyFinishes } from './build-facts.ts';

/** A build request, as builds.json keeps it: its format is the contracts package's (contracts/src/files/schemas.ts). */
export type { Build };
export type { BuildAsk, RebuildRequest, StoryUpdateRequest } from './build-asks.ts';
export type { BuildRequestEntry } from './build-facts.ts';
export { storyFinishes } from './build-facts.ts';

type Claimed = { claimed_by: string; claimed_at: string };

export class Builds extends BuildStore {
  /** A pending request that stands against a new one: a session has taken it, or (`rebuildToo`) it is a rebuild. */
  private stands(old: Build | undefined, rebuildToo = false): old is Build {
    if (!old || old.status !== 'pending') {
      return false;
    }
    return (rebuildToo && isRebuild(old)) || this.stateOf(old) !== 'queued';
  }

  /** What a request does to a build already pending for the PR: it stands, but the later of an Update and a Re-tell click wins while no session has taken it. */
  private keepPending(old: Build, update: boolean, retell: boolean): Build {
    // a rebuild asked from the panel stands until it's done
    if (isRebuild(old)) {
      return old;
    }
    // Update (new commits) and Re-tell from scratch: the later click wins while no session has taken it
    const switches =
      update &&
      old.mode === 'update' &&
      !!retell !== !!old.retell &&
      this.stateOf(old) === 'queued';
    if (!switches) {
      return old;
    }
    delete old.retell;
    if (retell) {
      old.retell = true;
    }
    return old;
  }

  /**
   * A new request, or the pending one already there for that PR. Throws on a bad repo or number. The URL is always rebuilt from them.
   * An update can carry `retell` (a whole new story instead of a "Since you read it" chapter) and `since` (sinceOf() in reads.ts,
   * plus the story id): where the reviewer's reading stopped. A queued update can still switch between the two.
   */
  request(ask: BuildAsk): Build {
    const prNumber = checkedPr(ask.repo, ask.number);
    return this.queue.update((all) => {
      const key = prKey(ask.repo, prNumber);
      const old = all[key];
      const update = isUpdateAsk(ask);
      if (old && old.status === 'pending') {
        return this.keepPending(old, update, !!ask.retell);
      }
      return (all[key] = askRecord(ask, prNumber, update));
    });
  }

  /**
   * A rebuild of a story the bridge serves: {story (its id), meta (its meta.json), mode ('rebuild' or 'rebuild_from'),
   * from_step (rebuild_from: the first chapter to re-tell, 2..chapters; 1 is a whole rebuild), guidance (what should
   * change, optional), chapters (how many it has), story_dir}. Throws on a bad mode or step. A pending request for the
   * story that no session has taken yet gives way to it (the later click wins); one being built stands, and comes back.
   */
  requestRebuild(request: RebuildRequest): Build {
    const checked = checkedRebuild(request);
    return this.queue.update((all) => {
      const old = all[checked.key];
      if (this.stands(old)) {
        return old;
      }
      return (all[checked.key] = rebuildRecord(request, checked, pendingOrNewId(old)));
    });
  }

  /**
   * An Update of a local story (it follows its branch, so no PR): `since` says where the reviewer's reading stopped (sinceOf())
   * and `meta` is the story's meta.json, which must say what its chapters were told over (told_head_oid). Keyed by the story
   * (story:<id>) like its rebuild. A pending request no session has taken gives way to it unless it is a rebuild, which stands
   * (a re-tell is the bigger ask); one being built stands too, and comes back.
   */
  requestStoryUpdate(request: StoryUpdateRequest): Build {
    const told = checkedStoryUpdate(request);
    return this.queue.update((all) => {
      const key = storyBuildKey(request.story);
      const old = all[key];
      if (this.stands(old, true)) {
        return old;
      }
      return (all[key] = storyUpdateRecord(request, told, pendingOrNewId(old)));
    });
  }

  /** The story's pending Update (a local story's, keyed by it), or null. */
  updateOf(id: string): Build | null {
    const build = this.all()[storyBuildKey(id)];
    const pendingUpdate = build?.status === 'pending' && build.mode === 'update';
    return pendingUpdate && build.story === id && build.kind === 'local' ? build : null;
  }

  /** Mark a request finished, by id or by repo#number (or story:<id>). */
  done(
    idOrKey: string,
    {
      story = null,
      failed = false,
      note = null,
    }: { story?: string | null; failed?: boolean; note?: string | null } = {},
  ): Build | null {
    return this.queue.finish(idOrKey, (build) => ({
      status: failed ? 'failed' : 'done',
      story: story || build.story || null,
      note,
    }));
  }

  /**
   * A story for the PR turned up (or was published again: `published`): finish its pending request when storyFinishes
   * says so, judged on the request as it is under the lock. Returns the request either way. `note` says what a rebuild kept.
   */
  settle(
    repo: string,
    number: number,
    {
      story,
      head = null,
      published = false,
      note = null,
    }: { story: string; head?: string | null; published?: boolean; note?: string | null },
  ): Build | null {
    return this.finishIf(prKey(repo, Number(number)), head, { published, story, note });
  }
  /** A local story was written again: finish its pending rebuild. */
  settleStory(id: string, { note = null }: { note?: string | null } = {}): Build | null {
    return this.finishIf(storyBuildKey(id), null, { published: true, story: id, note });
  }
  private finishIf(
    key: string,
    head: string | null,
    { published, story, note }: { published: boolean; story: string; note: string | null },
  ): Build | null {
    return this.queue.finish(key, (build) =>
      storyFinishes(build, head, { published })
        ? { status: 'done', story: story || build.story || null, note }
        : null,
    );
  }

  /** The claim a session holds on the PR's pending request, which it takes over unless another holds a fresh one. */
  private claimedBy(old: Build, repo: string, prNumber: number, stamp: Claimed): Build {
    if (old.claimed_by && old.claimed_by !== stamp.claimed_by && !this.queue.queued(old)) {
      throw new Error(
        `${repo}#${prNumber} is already being built by ${old.claimed_by} (claimed ${old.claimed_at}): ask the reviewer before taking it over`,
      );
    }
    return Object.assign(old, stamp);
  }

  /**
   * A session builds this PR's story by itself (the once-upon skill, no panel click): the PR's pending request is claimed
   * for `consumer`, or one is filed already claimed, so the PR page shows Building from the first poll and no listener
   * hands it out a second time. Calling it again refreshes the claim. A request another consumer holds a fresh claim on
   * (a listener partway through it) is not taken: this throws, naming the holder.
   * `story` is the PR's story when it has one, and `head` the PR's head when the caller knows it. A new request is then
   * an update of the story when the head moved past the story's, else a rebuild of it: an update at the same head would
   * never be finished by a republish, and a rebuild is finished by any publish (see storyFinishes).
   * Like a button's request it ends at the first publish (the skeleton), or by `done`; a claim left to go stale reads Queued.
   */
  begin(
    repo: string,
    number: number | string,
    {
      consumer,
      story = null,
      head = null,
    }: { consumer: string; story?: BegunStory | null; head?: string | null },
  ): Build {
    const prNumber = checkedPr(repo, number);
    return this.queue.update((all) => {
      const key = prKey(repo, prNumber);
      const old = all[key];
      const stamp = { claimed_by: consumer, claimed_at: new Date().toISOString() };
      if (old && old.status === 'pending') {
        return this.claimedBy(old, repo, prNumber, stamp);
      }
      return (all[key] = begunRecord(repo, prNumber, { story, head }, stamp));
    });
  }
}

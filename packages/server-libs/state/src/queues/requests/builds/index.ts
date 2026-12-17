/** A PR has one request at a time (key owner/repo#N); a local story's rebuild is keyed story:<id>. */

import { prKey, storyBuildKey } from '@once-upon-a-diff/terms/ids';
import type { Build } from '@once-upon-a-diff/contracts/files/schemas';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';
import { BuildStore } from './store.ts';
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
} from './asks.ts';
import { begunRecord, type BegunStory } from './build-begun.ts';
import { checkedPr, storyFinishes } from './build-facts.ts';

/** A build request, as builds.json keeps it: its format is the contracts package's (contracts/src/files/schemas.ts). */
export type { Build };
export type { BuildAsk, RebuildRequest, StoryUpdateRequest } from './asks.ts';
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

  /** A queued update can still switch between a retell and an addendum. */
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

  /** A pending request no session has taken gives way to it (the later click wins); one being built stands and comes back. */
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

  /** A pending request gives way to it unless it is a rebuild (the bigger ask); one being built stands and comes back. */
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

  /** A claim held fresh by another consumer throws, naming the holder; a claim left to go stale reads Queued. */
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

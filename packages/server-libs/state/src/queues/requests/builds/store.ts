/** The builds.json store: what is there, in what state, what a wait hands over, and the writes that settle a request. */
import path from 'node:path';
import { prKey, storyBuildKey } from '@once-upon-a-diff/terms/ids';
import { readerOf } from '@once-upon-a-diff/foundation/settings';
import { readBuild, type Build } from '@once-upon-a-diff/contracts/files/schemas';
import { strictBuild } from '@once-upon-a-diff/contracts/files/strict';
import { SESSION_QUIET_MS } from '@once-upon-a-diff/terms/liveness';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';
import type { StoryMeta } from '@once-upon-a-diff/stories/types';
import { RequestQueue } from '../queue.ts';
import { listeners, type Listener } from '../../../records/listeners/listeners.ts';
import { entryOf, handsTo, type BuildRequestEntry } from './build-facts.ts';

type BuildState = Build['status'] | 'building' | 'queued' | 'none';

export class BuildStore {
  declare home: string;
  declare file: string;
  declare queue: RequestQueue<Build>;
  constructor(home: string) {
    this.home = home;
    this.file = path.join(home, 'builds.json');
    this.queue = new RequestQueue<Build>(this.file, {
      claimFreshMs: SESSION_QUIET_MS,
      check: readBuild,
      strict: strictBuild,
    });
  }

  all(): Record<string, Build> {
    return this.queue.all();
  }
  /** Replaces the whole file, under its lock. */
  save(all: Record<string, Build>): void {
    this.queue.update((current) => {
      Object.keys(current).forEach((key) => delete current[key]);
      Object.assign(current, all);
    });
  }

  get(repo: string, number: number | string): Build | null {
    return this.all()[prKey(repo, Number(number))] || null;
  }
  /** The story's rebuild request (pending or the last one), or null: a PR story's under its PR, a local one's under its id. */
  rebuildOf(id: string, meta: StoryMeta | null): Build | null {
    const build =
      meta && meta.kind === 'github' && meta.repo && meta.number
        ? this.get(meta.repo, meta.number)
        : this.all()[storyBuildKey(id)] || null;
    return isRebuild(build) && build!.story === id ? build : null;
  }
  pending(): Build[] {
    return this.queue.pending();
  }

  /**
   * A pending request is "queued" until a listener claims it, then "building" while the claim is fresh.
   * `once-upon wait` claims each request it hands over. On a long build, `once-upon builds --start <id>`
   * refreshes the claim. A claim with no refresh for SESSION_QUIET_MS goes back to queued, and the next wait
   * hands it out again.
   */
  stateOf(build: Build | null, now = Date.now()): BuildState {
    if (!build) {
      return 'none';
    }
    if (build.status !== 'pending') {
      return build.status;
    }
    return this.queue.queued(build, now) ? 'queued' : 'building';
  }
  /** The request with its state, for the pages. */
  view(build: Build | null) {
    return build ? { ...build, state: this.stateOf(build) } : null;
  }

  claim(idOrKey: string, consumer: string | null): Build | null {
    return this.queue.claim(idOrKey, consumer);
  }

  /**
   * The build requests a wait should hand over: queued ones (never claimed, or a claim gone stale) for its repo,
   * or every repo when it has no --repo, oldest first. They come from builds.json, so ones asked before the
   * consumer started waiting aren't missed. Each is claimed for the consumer in the same locked write, so another
   * listener doesn't get it too.
   * A story wait (`story`) takes that story's rebuilds and nothing else. A repo or catch-all wait leaves a rebuild
   * to the story's own listener while one that takes build requests is live (`live`: listeners()).
   */
  toHand(
    consumer: string,
    {
      repo = null,
      story = null,
      live = null,
    }: {
      repo?: string | null;
      story?: string | null;
      live?: Pick<Listener, 'consumer' | 'live' | 'story' | 'builds'>[] | null;
    } = {},
  ): BuildRequestEntry[] {
    const storyTakers = (live || listeners(this.home)).filter(
      (listener) =>
        listener.live && listener.story && listener.builds && listener.consumer !== consumer,
    );
    const reader = readerOf(this.home);
    return this.queue
      .take(consumer, (build) => handsTo(build, { repo, story, storyTakers }))
      .map((build) => entryOf(build, reader));
  }
}

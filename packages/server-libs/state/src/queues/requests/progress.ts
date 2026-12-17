/**
 * What a session is doing for a story or PR right now: a build, update or rebuild request (builds/index.ts) or a fix request
 * (fixes/index.ts) that a listener has taken ("building") or not yet ("queued"). The panel's pulse says it, so Update gives
 * way to an in-progress line, and the agent board puts the PR's card in Working.
 */
import { storyBuildKey } from '@once-upon-a-diff/terms/ids';
import { isFixClaimed, readFixes, type FixRequest } from './fixes/index.ts';
import { sameRepo } from '@once-upon-a-diff/foundation/repos';
import { type Build, type Builds } from './builds/index.ts';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';
import type { StoryRequest } from '@once-upon-a-diff/contracts/types';

/** The PR number a pull request URL ends in (`…/pull/12`, maybe with `/files` or a query after it), or null. */
const pullNumberOf = (url: string | null | undefined): number | null => {
  const match = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url || '');
  return match ? Number(match[1]) : null;
};

const kindOf = (build: Build): StoryRequest['kind'] => {
  if (build.mode === 'rebuild' || build.mode === 'rebuild_from') {
    return 'rebuild';
  }
  return build.mode === 'update' ? 'update' : 'build';
};

/** A build request as a StoryRequest, or null once it is done, failed or none. */
function ofBuild(builds: Builds, build: Build | null, now: number): StoryRequest | null {
  const state = builds.stateOf(build, now);
  if (!build || (state !== 'queued' && state !== 'building')) {
    return null;
  }
  return {
    kind: kindOf(build),
    state,
    requested_at: build.requested_at,
    claimed_by: state === 'building' ? build.claimed_by || null : null,
    claimed_at: state === 'building' ? build.claimed_at || null : null,
  };
}

interface Ask {
  repo?: string | null;
  number?: number | null;
  story?: string | null;
}

/** The build request a PR (by repo and number) or a story is waiting on, or null. */
function buildFor(builds: Builds, { repo, number, story }: Ask): Build | null {
  let build: Build | null = null;
  if (repo && number) {
    build = builds.get(repo, number);
  } else if (story) {
    build = builds.all()[storyBuildKey(story)] || null;
  }
  // a rebuild belongs to the story it was asked for (a PR can have more than one story); builds and updates are the PR's
  return story && isRebuild(build) && build?.story !== story ? null : build;
}

const isPullOf = (fix: FixRequest, repo: string, number: number) =>
  !!fix.repo && sameRepo(fix.repo, repo) && pullNumberOf(fix.url) === Number(number);

/** Is this fix request for the story, or for the PR? */
function isFixFor(fix: FixRequest, { repo, number, story }: Ask): boolean {
  const forStory = !!story && fix.story === story;
  const forPr = !!repo && !!number && isPullOf(fix, repo, number);
  return fix.status === 'pending' && (forStory || forPr);
}

/** A pending fix request as a StoryRequest. */
function ofFix(fix: FixRequest, now: number): StoryRequest {
  const claimed = isFixClaimed(fix, now);
  return {
    kind: 'fix',
    state: claimed ? 'building' : 'queued',
    requested_at: fix.requested_at,
    claimed_by: claimed ? fix.claimed_by || null : null,
    claimed_at: claimed ? fix.claimed_at || null : null,
  };
}

/**
 * The unfinished request for a PR (by repo and number) and/or a story (by id), building ones first. A build request is
 * one per PR; a fix request belongs to a story.
 */
export function requestFor(
  home: string,
  builds: Builds,
  ask: Ask,
  now = Date.now(),
): StoryRequest | null {
  const own = ofBuild(builds, buildFor(builds, ask), now);
  const fixes = Object.values(readFixes(home))
    .filter((fix) => isFixFor(fix, ask))
    .map((fix) => ofFix(fix, now));
  const found = own ? [own, ...fixes] : fixes;
  return (
    found.sort(
      (first, second) => Number(second.state === 'building') - Number(first.state === 'building'),
    )[0] || null
  );
}

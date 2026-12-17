import path from 'node:path';
import { openTarget } from '@once-upon-a-diff/foundation/settings';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { afterRebuild } from '@once-upon-a-diff/core/features/publishing/after-rebuild';
import { vetRebuild, vetUpdate } from '@once-upon-a-diff/stories/rebuild';
import { createLocalStory } from '@once-upon-a-diff/stories/local-story';
import { clearStaleApproval } from '@once-upon-a-diff/core/features/review/approve';
import { noteTiming } from '@once-upon-a-diff/stories/timings';
import { findingsSummary, localStoryFindings } from '@once-upon-a-diff/stories/story-report';
import { out, err } from '../output.ts';
import { portState, serve } from '@once-upon-a-diff/core/orchestration/bridge/bridge';
import { localPageUrl } from '@once-upon-a-diff/state/records/page-links/page-key';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts } from '../types.ts';
import { type Rebuilt, pendingRebuild } from '@once-upon-a-diff/core/features/publishing/publish';
import { agentOf, bindStory, checkCardFlag, noteCard } from './stories-bind.ts';

/**
 * The link to print. What a command prints lands in a session's report and transcript, so the key stays out of it: the link
 * prints without its #key, and the page has remembered the key from the keyed link the command opened. The keyed link prints
 * on a terminal or with --with-key (to open elsewhere, or in a browser profile that has not opened one yet).
 */
export function printedLink(url: string, opts: CliOpts): string {
  return process.stdout.isTTY || opts['with-key'] ? url : url.split('#')[0];
}

type Told = {
  rebuilt: Rebuilt | null; // set by vet, when it publishes a rebuild
  updated: string | null; // set by vet, when it publishes a local story's Update: the story's id
  replaced: string | null; // set by vet, when a plain re-tell stands in for a pending Update: the story's id
};

type LocalVet = NonNullable<Parameters<typeof createLocalStory>[0]['vet']>;

/** Vets a telling: a Rebuild keeps what it keeps and tells the whole diff, an Update keeps its old chapters, any other telling is a plain re-tell. */
function vetTelling(builds: Builds, allowUncovered: boolean, told: Told): LocalVet {
  return ({ id, meta, diff, before, after }) => {
    const build = pendingRebuild(builds, id, meta);
    if (build) {
      const counts = vetRebuild(build, before, after, { diff, allowUncovered });
      told.rebuilt = { build, before, after, counts };
      return after;
    }
    if (!builds.updateOf(id)) {
      return null;
    }
    // an Update of this story waits: when the chapters lead with a "Since you read it" chapter they are vetted as the
    // Update (that chapter and the old ones as they were); any other telling is a plain re-tell, which replaces the Update
    if (!(after.chapters as { since?: unknown }[])[0]?.since) {
      told.replaced = id;
      return null;
    }
    vetUpdate(before, after, meta.head_oid, { diff, allowUncovered });
    told.updated = id;
    return after;
  };
}

function makeLocalStory(home: string, opts: CliOpts, builds: Builds, told: Told) {
  const started = performance.now();
  // how long the telling took, in the story's scratch folder beside story.mjs's own timings; a refused telling is
  // marked failed, as story.mjs marks its own
  const noteLocal = (extra: Record<string, unknown>) => {
    if (opts.chapters) {
      noteTiming(path.dirname(path.resolve(opts.chapters as string)), {
        command: 'local',
        ms: performance.now() - started,
        ...extra,
      });
    }
  };
  try {
    const made = createLocalStory({
      home,
      repo: path.resolve(opts.repo as string),
      base: opts.base as string,
      head: (opts.head as string | undefined) || 'HEAD',
      chapters: opts.chapters as string | undefined,
      id: opts.id as string | undefined,
      title: opts.title as string | undefined,
      allowMissing: !!opts['allow-missing'],
      allowUncovered: !!opts['allow-uncovered'],
      vet: vetTelling(builds, !!opts['allow-uncovered'], told),
    });
    noteLocal({ chapters: made.chapters, expanded: made.expanded });
    return made;
  } catch (error) {
    noteLocal({ failed: true });
    throw error;
  }
}

function settleTold(home: string, builds: Builds, made: { id: string; dir: string }, told: Told) {
  if (told.rebuilt) {
    const note = afterRebuild(home, { id: made.id, stateKey: made.id, ...told.rebuilt });
    builds.settleStory(made.id, { note });
    err(`${note}\n`);
  }
  if (told.replaced) {
    const note = 'Re-told from scratch, which replaces the Update that was asked for.';
    builds.settleStory(made.id, { note });
    err(`${note}\n`);
  }
  if (told.updated) {
    clearStaleApproval(new StoryStore({ home }), made.id, readMeta(made.dir).told_head_oid);
    const note = 'Added a "Since you read it" chapter for what changed since it was read.';
    builds.settleStory(made.id, { note });
    err(`${note}\n`);
  }
}

function reportTold(made: ReturnType<typeof createLocalStory>, opts: CliOpts) {
  err(`Story ${made.id}: ${made.files} files, ${made.chapters} chapters (${made.dir})\n`);
  if (made.ambiguous.length) {
    err(
      `  ${opts.head} is the tip of ${made.ambiguous.join(', ')}, so the story has no branch (no Create pull request); name one with --head\n`,
    );
  }
  if (made.unplaced.length) {
    err(
      `  ${made.unplaced.length} files aren't in a chapter; they show in a last "Not in a chapter yet" step\n`,
    );
  }
  if (made.unknown.length) {
    err(
      `  ${made.unknown.length} chapter files aren't in the diff and are skipped: ${made.unknown.join(', ')}\n`,
    );
  }
  if (opts.chapters) {
    // the quality rules the publish does not refuse (story.mjs check lists them); the exit status is not touched
    for (const line of findingsSummary(() => localStoryFindings(made.dir))) {
      err(`${line}\n`);
    }
  }
}

async function serveFor(home: string, cfg: Config, opts: CliOpts, port: number) {
  const state = await portState(home, port, cfg.token);
  const taken = `Port ${port} is held by something that isn't this home's bridge (another program, or a bridge for another home). Free it, or pass --port N`;
  if (state === 'old-token') {
    err(
      `The bridge on port ${port} started before the token changed, so this link won't open. Restart it: stop the running once-upon serve, then run it again\n`,
    );
  } else if (state === 'foreign' && !opts['no-serve']) {
    throw new Error(taken);
  } else if (state === 'foreign') {
    err(`${taken}\n`);
  } else if (state === 'free' && !opts['no-serve']) {
    await serve(home, cfg, { ...opts, port });
  } else if (state === 'free') {
    err(`No bridge on port ${port}. Start one with: once-upon serve\n`);
  }
}

export async function local(home: string, cfg: Config, opts: CliOpts) {
  if (!opts.repo || !opts.base) {
    throw new Error('usage: once-upon local --repo DIR --base REF [--head REF] [--chapters FILE]');
  }
  const agent = agentOf(opts);
  checkCardFlag(home, opts);
  const builds = new Builds(home);
  const told: Told = { rebuilt: null, updated: null, replaced: null };
  const made = makeLocalStory(home, opts, builds, told);
  settleTold(home, builds, made, told);
  bindStory(home, made.id, agent);
  noteCard(home, made.id, agent, opts);
  reportTold(made, opts);
  const port = Number(opts.port || cfg.port);
  const url = localPageUrl(port, made.id, cfg.token);
  await serveFor(home, cfg, opts, port);
  out(printedLink(url, opts));
  if (!opts['no-open']) {
    openTarget(url, home);
  }
}

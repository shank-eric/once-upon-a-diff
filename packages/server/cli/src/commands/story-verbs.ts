/*
 * `once-upon story <verb> --dir D`: the commands the once-upon skill runs over its scratch folder (bin/gather.sh fills it):
 * brief, build, check, publish, slice and merge. Their logic is the stories package's (story-brief.ts, story-build.ts,
 * story-fragments.ts); this is the command line around it: the options, the run that reports to stdout and stderr, the
 * `error:` line and the timings line every verb leaves in D/timings.jsonl. A build is the stories package's gate, then the
 * publish (here, since publishing lives above the stories package), then the findings. Makes no network calls.
 *
 * It reports its own errors (`error: <message>`, exit 1) so the skill's text is the same wherever the verb runs;
 * skills/once-upon/bin/story.mjs is a shim that runs this command.
 */
import path from 'node:path';
import { briefStory } from '@once-upon-a-diff/stories/story-brief';
import { buildFindings, buildStory, checkStory } from '@once-upon-a-diff/stories/story-build';
import { mergeStory, sliceStory } from '@once-upon-a-diff/stories/story-fragments';
import { shootStory } from '@once-upon-a-diff/stories/story-shoot';
import { noteTiming, type TimingExtra } from '@once-upon-a-diff/stories/timings';
import { publishFolder } from './stories.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { StoryOpts, StoryRun } from '@once-upon-a-diff/stories/story-tool';
import type { CliOpts, Command } from '../types.ts';
import { err, raw } from '../output.ts';

const VERBS = ['brief', 'build', 'check', 'publish', 'slice', 'merge', 'shoot'] as const;
type Verb = (typeof VERBS)[number];

const USAGE_LINE = `usage: once-upon story <${VERBS.join('|')}> --dir <scratch-dir> [--no-bridge] [--allow-uncovered] [--agent <name>] [--card <id>] [--chapter <key|n>] [--clear] [--final] [--diff <file> | --repo <dir> --base <ref> --head <ref>] [--story-dir <dir>] [--screens <file>]`;

/** A flag's value when it has a text one (a bare flag is `true`, which no text option takes). */
const text = (value: CliOpts[string]): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** The verb's options from the command line; null without a --dir that has a value. */
function storyOptsOf(opts: CliOpts): StoryOpts | null {
  const dir = text(opts.dir);
  if (!dir) {
    return null;
  }
  return {
    dir,
    chapters: text(opts.chapters),
    repo: text(opts.repo),
    base: text(opts.base),
    head: text(opts.head),
    diff: text(opts.diff),
    chapter: text(opts.chapter),
    agent: text(opts.agent),
    card: text(opts.card),
    final: opts.final === true,
    clear: !!opts.clear,
    noBridge: !!opts['no-bridge'],
    allowUncovered: !!opts['allow-uncovered'],
    allowMissing: !!opts['allow-missing'],
    storyDir: text(opts['story-dir']),
    screens: text(opts.screens),
  };
}

/**
 * Hands the folder to the publish `once-upon publish` runs, which copies chapters.json and file-map.json, with a meta.json
 * naming the PR and the commits it was told from, to where the bridge serves it (the repo's checkout when it knows one, else
 * ONCE_UPON_HOME). The extension then shows the panel on the PR page by itself, and picks up each rebuild within a few
 * seconds. It also says the story id, and the line that makes this session the story's own listener. While the panel's
 * Rebuild is pending for the story, publish refuses chapters that change the ones it keeps or leave a file or hunk untold,
 * and keeps the drafts the new chapters dropped (stories/src/rebuild.ts). Prints nothing on stdout.
 */
function publishStory(home: string, opts: StoryOpts, run: StoryRun): void {
  const dest = publishFolder(home, {
    dir: path.resolve(opts.dir),
    // an author's story stays bound to it through every chapter's build (a publish without --agent drops the binding)
    ...(opts.allowUncovered ? { 'allow-uncovered': true } : {}),
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(opts.card ? { card: opts.card } : {}),
  });
  run.say(`Once Upon a Diff: ${dest}`);
  // this session can keep answering the story's questions, ahead of the repo's listener
  run.say(
    `Story ${path.basename(dest)}. To answer its panel questions from this session: /once-upon-listen --story ${path.basename(dest)}`,
  );
}

async function buildAndPublish(home: string, opts: StoryOpts, run: StoryRun): Promise<void> {
  const built = await buildStory(opts, run);
  if (!opts.noBridge) {
    publishStory(home, opts, run);
  }
  buildFindings(built, run);
}

const VERB_RUNS: Record<Verb, (home: string, opts: StoryOpts, run: StoryRun) => Promise<void>> = {
  brief: (_home, opts, run) => briefStory(opts, run),
  build: buildAndPublish,
  check: (_home, opts, run) => checkStory(opts, run),
  publish: async (home, opts, run) => publishStory(home, opts, run),
  slice: (_home, opts, run) => sliceStory(opts, run),
  merge: (_home, opts, run) => mergeStory(opts, run),
  shoot: shootStory,
};

const isVerb = (word: string | undefined): word is Verb => VERBS.some((verb) => verb === word);

async function story(home: string, _cfg: Config, cliOpts: CliOpts): Promise<void> {
  const verb = cliOpts._?.[0];
  const opts = storyOptsOf(cliOpts);
  if (!isVerb(verb) || !opts) {
    err(`${USAGE_LINE}\n`);
    process.exitCode = 1;
    return;
  }
  if (cliOpts.card !== undefined && !opts.card) {
    err('error: --card needs a card id\n');
    process.exitCode = 1;
    return;
  }
  const extra: TimingExtra = {};
  let failed = false;
  const run: StoryRun = {
    say: (line) => err(`${line}\n`),
    print: (text) => void raw(text),
    fail: () => {
      failed = true;
      process.exitCode = 1;
    },
    extra,
  };
  const started = performance.now();
  try {
    await VERB_RUNS[verb](home, opts, run);
  } catch (err) {
    run.say(`error: ${(err as Error).message}`);
    run.fail();
  } finally {
    // how long the verb took, next to the story's files (a verb that fails without throwing counts as failed too)
    noteTiming(opts.dir, {
      command: verb,
      ms: performance.now() - started,
      ...extra,
      ...(failed ? { failed: true } : {}),
    });
  }
}

export const storyVerbCommands: Command[] = [
  {
    name: 'story',
    subs: VERBS,
    usage: [
      "  once-upon story brief   --dir D [--repo R --base B --head H]   what Claude reads to plan a story: files, commits, reviews, threads, CI, viewed, and each hunk's id",
      '                                                                 (also written to D/hunks.txt, the numbered diff); a local story passes --repo --base --head in place of pr.json',
      '  once-upon story build   --dir D [--no-bridge] [--agent NAME] [--card ID]   D/chapters.json -> D/file-map.json, then publish; gives each chapter a key (written back to',
      '                                                                 D/chapters.json); fails if a file is unplaced, a chapter has no refs list, a ref or comment is wrong, or a',
      '                                                                 hunk is told by no chapter (--allow-uncovered publishes anyway)',
      "  once-upon story check   --dir D [--chapters F] [--final]       the story's quality findings (stories/src/quality.ts), one per line; exit 1 on any `fail`;",
      '                                                                 a chapter with no narrative is still being written until --final; build prints the same as a summary',
      '  once-upon story publish --dir D [--agent NAME] [--card ID]         publish the story as `once-upon publish` does (build does this too), and say the story id',
      "  once-upon story slice   --dir D --chapter K                    what one chapter's writer reads: map, neighbours, key points (D/points.json), numbered diff",
      '  once-upon story merge   --dir D [--clear]                      lay D/fragments/*.json (one per chapter) onto D/chapters.json; never publishes (--clear deletes them instead)',
      "  once-upon story shoot   --dir D --repo R --story-dir S        shoot the screens D/screens.json asks for (the repo's `screens` setting serves the app) into S/shots/ and chapters.json; takes the browser lock itself, so run it plain",
      "                                                                 slice and merge read D/pr.diff, or --diff F, or a local story's --repo R --base B --head H; every verb adds its time to D/timings.jsonl",
    ],
    run: story,
  },
];

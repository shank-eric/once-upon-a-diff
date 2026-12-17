/*
 * Stories: list what the bridge can serve, make a local story over commits
 * (local), and publish a once-upon folder where the bridge finds it.
 */
import path from 'node:path';
import { openTarget } from '@once-upon-a-diff/foundation/settings';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Listening, ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { recordPublishedCard, cardForTold } from '@once-upon-a-diff/core/features/cards/story-card';
import { isStoryDir } from '@once-upon-a-diff/stories/meta';
import { RESERVED_IDS, indexStory } from '@once-upon-a-diff/stories/placement';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { out, err } from '../output.ts';
import { localPageUrl } from '@once-upon-a-diff/state/records/page-links/page-key';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import { publishPrStory } from '@once-upon-a-diff/core/features/publishing/publish';
import { agentOf, bind, bindStory, checkCardFlag } from './stories-bind.ts';
import { local, printedLink } from './stories-local.ts';

function list(home: string) {
  const store = new StoryStore({ home });
  for (const story of store.list()) {
    out(
      `${story.id}\t${story.kind}\t${story.repo ? `${story.repo}#${story.number}` : ''}\t${story.title}\t${story.dir}`,
    );
  }
}

/** `once-upon page --story ID`: prints a local story's page link (keyless unless on a terminal or --with-key) and opens it with its key. */
function page(home: string, cfg: Config, opts: CliOpts) {
  const id = String(opts.story || '');
  const store = new StoryStore({ home });
  const story = store.list().find((candidate) => candidate.id === id);
  if (!story || story.kind !== 'local') {
    throw new Error(`no local story ${id || '(say --story ID)'}: once-upon list shows them`);
  }
  const url = localPageUrl(Number(opts.port || cfg.port), id, cfg.token);
  out(printedLink(url, opts));
  const bound = new Listening(home).activeBinding(id);
  if (bound) {
    err(
      `Built by the agent ${bound.agent}: run once-upon wait --story ${id} in the session that launched it, and its questions go to the agent\n`,
    );
  }
  if (!opts['no-open']) {
    openTarget(url, home);
  }
}

/**
 * Publishes a once-upon folder where the bridge serves it and binds it to `--agent`, saying what it did on stderr; returns
 * where it went. Reads only `dir`, `id`, `allow-uncovered`, `agent`, `card` and `session` (the card the story is recorded on). It prints nothing on stdout: `publish` prints the
 * place, `story build` and `story publish` say it in their own words.
 */
export function publishFolder(home: string, opts: CliOpts): string {
  checkCardFlag(home, opts);
  const agent = agentOf(opts);
  const { id, dest } = publishPrStory(home, {
    dir: opts.dir as string,
    id: opts.id as string | undefined,
    allowUncovered: !!opts['allow-uncovered'],
    onNote: (note) => err(`${note}\n`),
  });
  const session = typeof opts.session === 'string' && opts.session ? opts.session : ownSession();
  const named = { card: typeof opts.card === 'string' ? opts.card : null, agent, session };
  recordPublishedCard(home, {
    story: id,
    card: cardForTold(home, { id, title: '', repo: null, branch: null }, named),
    warn: (line) => err(`${line}\n`),
  });
  bindStory(home, id, agent);
  return dest;
}

function publish(home: string, _cfg: Config, opts: CliOpts) {
  if (!opts.dir) {
    throw new Error('usage: once-upon publish --dir <once-upon folder>');
  }
  out(publishFolder(home, opts));
}

function stories(home: string, _cfg: Config, opts: CliOpts) {
  const [verb, id, dir] = (opts._ as string[] | undefined) ?? [];
  if (verb !== 'index' || !id || !dir) {
    throw new Error('usage: once-upon stories index ID DIR');
  }
  if (!STORY_ID_RE.test(id) || RESERVED_IDS.includes(id)) {
    throw new Error(`"${id}" is not a story id`);
  }
  if (path.basename(dir) !== id || !isStoryDir(dir)) {
    throw new Error(`${dir} is not the folder of story ${id}`);
  }
  indexStory(home, id, path.resolve(dir));
  out(`indexed ${id}`);
}

export const storyCommands: Command[] = [
  {
    name: 'list',
    usage: [
      '  once-upon list                                                stories the bridge can serve',
    ],
    run: list,
  },
  {
    name: 'stories',
    usage: [
      '  once-upon stories index ID DIR                                record where a story folder is in stories.json (doctor --fix does it for all)',
    ],
    run: stories,
  },
  {
    name: 'local',
    needsConfig: true,
    usage: [
      '  once-upon local   --repo DIR --base REF [--head REF] [--chapters FILE] [--id ID] [--title T] [--agent NAME] [--card ID] [--no-open] [--with-key] [--allow-uncovered] [--allow-missing]',
      '                                                                 story over local commits, served at /local/<id>/; with a Rebuild',
      '                                                                 pending, the chapters must keep what it keeps and tell every file and hunk',
    ],
    run: local,
  },
  {
    name: 'bind',
    usage: [
      '  once-upon bind    --story ID (--agent NAME [--session ID] | --clear)   the agent that built a story answers its questions: the session that owns',
      "                                                                 the agent (a subagent has its parent's, from CLAUDE_CODE_SESSION_ID) relays them with SendMessage",
      '                                                                 when it waits for the story; publish and local take --agent NAME to bind as they build',
    ],
    run: bind,
  },
  {
    name: 'page',
    needsConfig: true,
    usage: [
      "  once-upon page    --story ID [--no-open] [--with-key]         a local story's page link (keyless; --with-key or a terminal prints its key too)",
    ],
    run: page,
  },
  {
    name: 'publish',
    usage: [
      '  once-upon publish --dir DIR [--id ID] [--agent NAME] [--card ID] [--allow-uncovered]     copy a once-upon folder into <checkout>/.once-upon/<owner>-<repo>-<N>/ (or ~/.once-upon/)',
      "                                                                 and finish the PR's build request; a Rebuild must keep what it keeps, tell",
      '                                                                 every file and hunk, and keeps the drafts the new chapters dropped',
    ],
    run: publish,
  },
];

import { StoryStore } from '@once-upon-a-diff/stories/store';
import { AGENT_RE, Listening, ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { supersedeStoryteller } from '@once-upon-a-diff/core/features/runs/service';
import { storyIdOf } from './inbox.ts';
import {
  cardForTold,
  recordStoryCard,
  whyNotCard,
} from '@once-upon-a-diff/core/features/cards/story-card';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { out, err } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts } from '../types.ts';

/** --agent NAME, checked before a build starts: the named agent that built the story and answers its questions. */
export function agentOf(opts: CliOpts): string | null {
  if (opts.agent === undefined) {
    return null;
  }
  if (typeof opts.agent !== 'string' || !AGENT_RE.test(opts.agent)) {
    throw new Error("--agent is the agent's name, like ou-fix-thing (letters, digits, . _ -)");
  }
  return opts.agent;
}

/**
 * Binds the story to its agent, owned by this session (the parent's, for a subagent), and says so, and whether that
 * session is running. A story built without --agent drops an older binding, so a rebuild by someone else doesn't send
 * its questions to the agent that built it before. A story re-told by another agent finishes the previous agent's
 * storyteller run, if it is still parked in review or waiting (superseded).
 */
export function bindStory(home: string, id: string, agent: string | null): void {
  if (!agent) {
    const before = new Listening(home).binding(id);
    if (before && new Listening(home).unbind(id)) {
      err(`Story ${id}: no longer bound to ${before.agent} (it was built again without --agent)\n`);
    }
    return;
  }
  const session = ownSession();
  const previous = new Listening(home).binding(id);
  new Listening(home).bind(id, agent, session);
  err(`${bindingLine(home, id, agent, session)}\n`);
  supersedeStoryteller(home, previous, agent, (line) => err(`${line}\n`));
}

/** What a new binding says: who relays, or why nothing will. */
function bindingLine(home: string, id: string, agent: string, session: string | null): string {
  if (!session) {
    return `Story ${id}: bound to ${agent}, but no CLAUDE_CODE_SESSION_ID says which session owns it, so nothing will relay (once-upon bind --story ${id} --agent ${agent} --session <id>)`;
  }
  if (!new Listening(home).sessionLive(session)) {
    return `Story ${id}: bound to ${agent}, but session ${session} isn't in Claude Code's session registry as running, so nothing will relay until it is`;
  }
  return `Story ${id}: its questions go to ${agent}, relayed by the session that launched it (once-upon wait there)`;
}

function showBinding(home: string, id: string) {
  const bound = new Listening(home).binding(id);
  out(
    bound
      ? `${id}: ${bound.agent}, session ${bound.session || '(unknown)'}, ${new Listening(home).activeBinding(id) ? 'in use' : 'stale or its session has ended'}`
      : `${id}: not bound`,
  );
}

function bindTo(home: string, id: string, agent: string, opts: CliOpts) {
  const session = typeof opts.session === 'string' && opts.session ? opts.session : ownSession();
  new Listening(home).bind(id, agent, session);
  out(`${id}: ${agent}, session ${session || '(unknown)'}`);
  if (!session || !new Listening(home).sessionLive(session)) {
    err(`${bindingLine(home, id, agent, session)}\n`);
  }
}

/** `once-upon bind --story ID --agent NAME [--session ID] | --clear`: the story's questions go to the agent that built it. */
export function bind(home: string, cfg: Config, opts: CliOpts) {
  if (!opts.story || opts.story === true) {
    throw new Error('usage: once-upon bind --story ID (--agent NAME [--session ID] | --clear)');
  }
  const id = storyIdOf(home, String(opts.story));
  if (!new StoryStore({ home }).dirOf(id)) {
    throw new Error(`no story ${id}: once-upon list shows them`);
  }
  if (opts.clear) {
    out(new Listening(home).unbind(id) ? `${id}: unbound` : `${id}: wasn't bound`);
    return;
  }
  const agent = agentOf(opts);
  if (agent) {
    bindTo(home, id, agent, opts);
  } else {
    showBinding(home, id);
  }
}

const textOr = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const toldFacts = (id: string, meta: Record<string, unknown>) => ({
  id,
  title: String(meta.title || id),
  repo: textOr(meta.repo),
  branch: textOr(meta.branch),
  recorded: textOr(meta.card),
});

/** Records the card a told story is for (core's story-card.ts): `--card`, the run's card, the open card the story names, the branch's one open card, else a new one. */
export function noteCard(home: string, id: string, agent: string | null, opts: CliOpts): void {
  const dir = new StoryStore({ home }).dirOf(id);
  const meta = dir ? readMeta(dir) : null;
  if (!meta) {
    return;
  }
  const warn = (line: string) => err(`${line}\n`);
  const session = typeof opts.session === 'string' && opts.session ? opts.session : ownSession();
  const card = cardForTold(
    home,
    toldFacts(id, meta),
    { card: typeof opts.card === 'string' ? opts.card : null, agent, session },
    warn,
  );
  if (card) {
    recordStoryCard(home, { story: id, card, takeSlot: true, warn });
  }
}

export function checkCardFlag(home: string, opts: CliOpts): void {
  const why = opts.card === undefined ? null : whyNotCard(home, opts.card);
  if (why) {
    throw new Error(why);
  }
}

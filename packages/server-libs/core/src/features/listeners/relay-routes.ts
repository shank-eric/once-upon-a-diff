import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import {
  relayBinding,
  touchBinding,
  type Binding,
} from '@once-upon-a-diff/state/records/listeners/binding';
import { noteHanded } from '@once-upon-a-diff/state/queues/requests/conversation';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';

/** The story an entry is about when an agent can take it (a rebuild request, not a build or an update), else null. */
export function relayStory(entry: {
  type: string;
  story?: unknown;
  mode?: unknown;
}): string | null {
  const story = typeof entry.story === 'string' ? entry.story : null;
  if (entry.type === 'question' || entry.type === 'fix_request' || entry.type === 'approved') {
    return story;
  }
  if (
    entry.type === 'build_request' &&
    (entry.mode === 'rebuild' || entry.mode === 'rebuild_from')
  ) {
    return story;
  }
  return null;
}

/** A used binding is touched so a long session's does not expire under it. */
export function relaysOf(
  home: string,
  entries: { type: string; id?: unknown; story?: unknown; mode?: unknown }[],
  owner: string | null,
): Map<string, Binding> {
  const relays = new Map<string, Binding>();
  const bindings = new Map<string, Binding | null>();
  for (const entry of entries) {
    const story = relayStory(entry);
    if (!story) {
      continue;
    }
    if (!bindings.has(story)) {
      bindings.set(story, relayBinding(home, story, owner));
    }
    const bound = bindings.get(story);
    if (!bound || !mayRelay(home, entry, bound.agent)) {
      continue;
    }
    relays.set(entry.id as string, bound);
    touchBinding(home, story);
  }
  return relays;
}

/** Notes each relayed question as handed to its story's agent, through the wait's `consumer`. */
export function noteRelayed(
  home: string,
  relays: Map<string, Binding>,
  questions: { id: string }[],
  consumer: string,
): void {
  for (const [id, bound] of relays) {
    if (questions.some((question) => question.id === id)) {
      noteHanded(home, [id], bound.agent, consumer);
    }
  }
}

/** Is `agent` the author of a branch (an author in the agent registry), not a storyteller or another helper? */
function isAuthor(home: string, agent: string): boolean {
  return new AgentRegistry(home)
    .agents()
    .some((one) => one.name === agent && one.kind === 'author');
}

/** Questions and rebuilds go to the teller; fix requests and approvals only to a registered author, for a local story. */
export function mayRelay(
  home: string,
  entry: { type: string; story?: unknown },
  agent: string,
): boolean {
  if (entry.type !== 'fix_request' && entry.type !== 'approved') {
    return true;
  }
  const story = typeof entry.story === 'string' ? entry.story : '';
  const store = new StoryStore({ home });
  const dir = story ? store.dirOf(story) : null;
  return !!dir && readMeta(dir).kind === 'local' && isAuthor(home, agent);
}

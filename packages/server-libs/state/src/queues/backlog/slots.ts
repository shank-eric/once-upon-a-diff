/** A slot is held by a running, plan-check or fixing author; one at a question or story review has handed it back, and one silent past STALE_MS is dead. */
import { runIsLive, runIsOpen, runIsWorking } from '../../records/agents/events.ts';
import { type LedgerAgent } from '../../records/agents/ledger.ts';
import { DEFAULT_SLOTS } from '../../records/agents/registry/index.ts';

export { DEFAULT_SLOTS };

/** One owner: the editor whose session launched the run (`session`), else the one its registered sid is. */
function ownerOf(
  agent: Pick<LedgerAgent, 'sid' | 'session'>,
  editors: Pick<LedgerAgent, 'sid' | 'session'>[],
): Pick<LedgerAgent, 'sid' | 'session'> | null {
  return (
    (agent.session ? editors.find((one) => one.session === agent.session) : undefined) ??
    editors.find((one) => one.sid === agent.sid) ??
    null
  );
}

function editorAuthors(
  editor: Pick<LedgerAgent, 'sid' | 'session'>,
  agents: LedgerAgent[],
  nowMs: number,
): LedgerAgent[] {
  // the open editors, this one among them (a caller may hand over one the registry no longer lists as open)
  const editors: Pick<LedgerAgent, 'sid' | 'session'>[] = [
    editor,
    ...agents.filter(
      (one) =>
        one.kind === 'editor' &&
        runIsOpen(one) &&
        !(one.sid === editor.sid && one.session === editor.session),
    ),
  ];
  return agents
    .filter((agent) => {
      if (agent.kind !== 'author' || !runIsLive(agent, nowMs)) {
        return false;
      }
      const owner = ownerOf(agent, editors);
      return owner?.sid === editor.sid && owner?.session === editor.session;
    })
    .sort((first, second) => (first.started?.getTime() ?? 0) - (second.started?.getTime() ?? 0));
}

export interface Slots {
  slots: number;
  in_use: number;
  free: number;
  /** the editor's open authors, those holding a slot or not */
  authors: LedgerAgent[];
}

/** How many of an editor's slots its authors hold. */
export function slotsInUse(
  editor: Pick<LedgerAgent, 'sid' | 'session' | 'slots'>,
  agents: LedgerAgent[],
  nowMs: number,
): Slots {
  const authors = editorAuthors(editor, agents, nowMs);
  const slots = editor.slots ?? DEFAULT_SLOTS;
  const inUse = authors.filter((agent) => runIsWorking(agent)).length;
  return { slots, in_use: inUse, free: Math.max(0, slots - inUse), authors };
}

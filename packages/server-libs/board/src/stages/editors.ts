/** An author is linked to its editor by its run's launching session, else its registered sid; never by name or task. */
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { slotsInUse } from '@once-upon-a-diff/state/queues/backlog/slots';
import type { LiveSession } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import type { BoardAgentEditor, BoardEditor } from '@once-upon-a-diff/contracts/types';
import { laneOf } from './lanes.ts';
import { sameLaneKey, shortLane } from '@once-upon-a-diff/terms/lane-key';

// the session it registered from, in full (the sid8 would match another session's prefix)
function liveSessionOf(editor: LedgerAgent, live: LiveSession[]): string | null {
  const session = editor.session;
  if (!runIsOpen(editor) || !session) {
    return null;
  }
  return live.some((one) => one.session === session) ? session : null;
}

const startedMs = (agent: LedgerAgent): number => agent.started?.getTime() ?? 0;

/** The editors that are shown, newest registration first: an open run whose full session id is a live session. One per session. */
export function liveEditors(editors: LedgerAgent[], live: LiveSession[]): LedgerAgent[] {
  const bySession = new Map<string, LedgerAgent>();
  for (const editor of editors) {
    const session = liveSessionOf(editor, live);
    if (!session) {
      continue;
    }
    const held = bySession.get(session);
    if (!held || startedMs(editor) > startedMs(held)) {
      bySession.set(session, editor);
    }
  }
  return [...bySession.values()];
}

export interface EditorFacts {
  /** the registered editors (`kind: 'editor'`), read apart from the agents */
  editors: LedgerAgent[];
  agents: LedgerAgent[];
  live: LiveSession[];
  /** whether a session's tab can be brought forward (the status source knows it, as a session card's focus) */
  canFocus: (session: string) => boolean;
  nowMs: number;
}

export function editorsOf(facts: EditorFacts): {
  editors: BoardEditor[];
  editorOf: (agent: LedgerAgent) => BoardAgentEditor | null;
  /** sets every label (the editors', and those on their authors) to the lane's label */
  relabel: (labels: Map<string, string>) => void;
} {
  const { agents, nowMs } = facts;
  const links = new Map<string, BoardAgentEditor>();
  const bySession = new Map<string, BoardAgentEditor>();
  const shown: BoardEditor[] = [];
  for (const editor of liveEditors(facts.editors, facts.live)) {
    const lane = laneOf(editor.cwd ?? '', editor.repo ?? null);
    const session = editor.session as string;
    const link: BoardAgentEditor = {
      lane,
      label: shortLane(lane),
      title: facts.live.find((one) => one.session === session)?.name || editor.sid,
      session,
      can_focus: facts.canFocus(session),
    };
    links.set(editor.sid, link);
    bySession.set(session, link);
    const { slots, in_use, authors } = slotsInUse(editor, agents, nowMs);
    shown.push({
      ...link,
      name: editor.name,
      slots,
      in_use,
      since: editor.started?.toISOString() ?? null,
      authors: authors.map((agent) => ({
        key: agentKey(agent),
        name: agent.name,
        state: agent.state,
        review: !!agent.review,
        task: agent.task,
        beat: agent.beat ?? null,
      })),
    });
  }
  return {
    relabel: (labels) => {
      // two editors on one lane are told apart by their sessions' names
      const sharing = (lane: string) => shown.filter((one) => sameLaneKey(one.lane, lane));
      const labelOf = (one: BoardAgentEditor) => {
        const label = labels.get(one.lane) ?? one.label;
        const group = sharing(one.lane);
        if (group.length < 2) {
          return label;
        }
        // two tabs can have one name: then the first 8 of the session's id tell them apart
        const same = group.filter((other) => other.title === one.title).length > 1;
        return `${label} (${same ? one.session.slice(0, 8) : one.title})`;
      };
      for (const link of links.values()) {
        link.label = labelOf(link);
      }
      for (const editor of shown) {
        editor.label = labelOf(editor);
      }
      // in the order the labels read, so "widgets (alpha)" is above "widgets (beta)"
      shown.sort((first, second) => first.label.localeCompare(second.label));
    },
    editors: shown,
    // an author of any state (a finished one keeps its editor on its card): by the session its run was launched from, else its registered sid
    editorOf: (agent) => {
      if (agent.kind !== 'author') {
        return null;
      }
      return (
        (agent.session ? bySession.get(agent.session) : undefined) ?? links.get(agent.sid) ?? null
      );
    },
  };
}

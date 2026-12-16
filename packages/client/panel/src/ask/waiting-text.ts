/*
 * The line under a question with no answer, worked out from the status a session put on it.
 */
import type { Question } from '@once-upon-a-diff/contracts/types';

type Status = NonNullable<Question['status']>;
type Waiting = {
  state: 'queued' | 'working' | 'stalled' | 'expired';
  text: string;
  note: string | null;
};

function workingLine(status: Status, session: string): Waiting {
  // relayed to the agent that built the story: the session that sent it on is named too
  const text = status.via
    ? `Sent to ${session}, which built this story, through ${status.via}`
    : `${session} is working on it`;
  return { state: 'working', text, note: status.note };
}

function relayingLine(status: Status, session: string): Waiting {
  // the relay printed it, and the agent has said nothing yet
  return {
    state: 'queued',
    text: `Waiting for ${status.via || 'the relay'} to pass it to ${session}, which built this story`,
    note: null,
  };
}

function stalledLine(status: Status, session: string, quietAt: string): Waiting {
  const who = status.via
    ? `Nothing from ${session} since ${quietAt || 'it was handed over'}, and ${status.via} may not have passed it on`
    : `${session} took it${quietAt ? ` and has been quiet since ${quietAt}` : ' and has gone quiet'}`;
  return {
    state: 'stalled',
    text: `${who}. No session will pick it up again: ask it again, or dismiss it.`,
    note: status.note,
  };
}

function statusLine(
  status: Status | null | undefined,
  session: string,
  quietAt: string,
): Waiting | null {
  switch (status?.state) {
    case 'working':
      return workingLine(status, session);
    case 'relaying':
      return relayingLine(status, session);
    case 'expired':
      return {
        state: 'expired',
        text: 'Nobody will pick this up: ask again, or dismiss it.',
        note: null,
      };
    case 'stalled':
      return stalledLine(status, session, quietAt);
    default:
      return null;
  }
}

/**
 * The line under a question with no answer: what a session says it is doing, that none has it yet, or that the one
 * that had it went quiet. `listening` is the status light's word on whether a session is listening at all (null: not
 * known yet).
 */
export function waitingText(
  question: Pick<Question, 'handed_to' | 'status'>,
  { listening = null, quietAt = '' }: { listening?: boolean | null; quietAt?: string } = {},
): Waiting {
  const status = question.status;
  const session = status?.by || question.handed_to || 'the Claude session';
  const fromStatus = statusLine(status, session, quietAt);
  if (fromStatus) {
    return fromStatus;
  }
  // queued, or an older bridge that gives no status: handed over means a session has it
  if (question.handed_to) {
    return {
      state: 'working',
      text: `Waiting for an answer from ${question.handed_to}`,
      note: null,
    };
  }
  return {
    state: 'queued',
    text:
      listening === false
        ? 'Queued. No Claude session is listening yet.'
        : 'Queued. No session has picked it up yet.',
    note: null,
  };
}

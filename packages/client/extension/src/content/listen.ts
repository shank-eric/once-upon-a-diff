/*
 * Start listening on GitHub pages (the panel, and the notice on PR lists and a PR's Conversation tab), through the service
 * worker to the bridge's board routes (the same ones the board page's Start listening uses): which idle Claude Code sessions
 * may be typed into, typing the listen line into one, and queueing it for a session nothing can type into. The bridge makes the line and checks the session again, so
 * nothing the page sends is text to type.
 */
import { bridgeProblem } from '@once-upon-a-diff/bridge-client/client';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { BRIDGE_TOO_OLD, NOT_THE_BRIDGE } from '../bridge-words.ts';
import type { Bridge, BridgeAnswer } from './bridge.ts';
import type { PanelOptions } from '@once-upon-a-diff/panel/shell/overlay/index';
import type { ListenTarget } from '@once-upon-a-diff/contracts/types';

type Call = Bridge['call'];

/** Why a call failed, in words the panel can show after "Couldn't start it:". */
export function listenError(answer: Extract<BridgeAnswer, { ok: false }>): string {
  const error = String(answer.error || `HTTP ${answer.status}`);
  if (error === 'unreachable') {
    return 'the bridge is not running';
  }
  if (error === 'extension reloaded') {
    return 'the extension was reloaded, so reload this page';
  }
  if (error === 'not-configured' || answer.status === 401) {
    return 'the extension has no working bridge token (see its options)';
  }
  if (error === 'not-the-bridge') {
    return NOT_THE_BRIDGE;
  }
  if (error === 'bridge-too-old') {
    return BRIDGE_TOO_OLD;
  }
  if (bridgeProblem(answer) === 'old') {
    return 'the bridge is older than this panel, so restart it (once-upon serve)';
  }
  return error;
}

/**
 * opts.listen for the story with this id, or for a page with no story (the notice on a PR list, which only starts a repo's
 * listener). `call` is the bridge client's call (a test passes its own).
 */
export function createListenOption(
  call: Call,
  storyId: string | null = null,
): NonNullable<PanelOptions['listen']> {
  /** The story's id for a story target; a page with no story has none, so it can only ask for a repo. */
  const storyOf = (): string => {
    if (!storyId) {
      throw new Error('this page has no story to listen for');
    }
    return storyId;
  };
  return {
    sessions: async (target: ListenTarget) => {
      const answer = await call(ROUTES.boardListenSessions, {
        query: target.scope === 'story' ? { story: storyOf() } : { repo: target.repo },
      });
      if (!answer.ok) {
        throw new Error(listenError(answer));
      }
      const { sessions, line, storyLine, typing } = answer.body;
      return { sessions, line, ...(storyLine ? { storyLine } : {}), typing };
    },
    queue: async (target: ListenTarget) => {
      const answer = await call(ROUTES.boardListenQueue, {
        body: target.scope === 'story' ? { story: storyOf() } : { repo: target.repo },
      });
      if (!answer.ok) {
        throw new Error(listenError(answer));
      }
    },
    start: async (sessionId: string, target: ListenTarget) => {
      const answer = await call(ROUTES.boardType, {
        body: {
          kind: 'listen',
          session: sessionId,
          ...(target.scope === 'story' ? { story: storyOf() } : { repo: target.repo }),
        },
      });
      if (!answer.ok) {
        throw new Error(listenError(answer));
      }
    },
  };
}

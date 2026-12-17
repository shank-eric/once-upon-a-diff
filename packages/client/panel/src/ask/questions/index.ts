// The mark says which answer the panel drew, not when the request arrived.
import { createReadWatch } from '../question-list.ts';
import { act, mark } from './act.ts';
import type { ActEnv } from './act.ts';
import { createAsk } from './ask.ts';
import { buildModel } from './model.ts';
import { freshState } from './state.ts';
import type { Act } from './state.ts';
import { listView } from './view.ts';
import { createUnreadWatch } from './watch.ts';
import type { PanelContext } from '../../host/context.ts';
import type { Clock } from '@once-upon-a-diff/ui-kit/components/elapsed';

const SLOW_EVERY = 6; // ticks: 6 x 5s = every 30s with nothing waiting
/** How long an answer has to sit in view, in the open dock, before it counts as read. */
const READ_AFTER_MS = 1500;

export function createQuestions(context: PanelContext) {
  const { state, opts, shell } = context;
  const memo = freshState();
  const watch = createReadWatch({
    afterMs: READ_AFTER_MS,
    canRead: () => document.visibilityState === 'visible' && state.chatOpen,
    find: (id) => memo.questions.find((question) => question.id === id),
    onRead: (id, upto) => {
      mark(env, 'read', [id], { seen: { [id]: upto }, auto: true });
    },
  });
  const unread = createUnreadWatch(context, watch);

  /** The questions' own clock: a tick a second while the tab shows, for the elapsed times to count up. Stopped with the panel. */
  const listeners = new Set<() => void>();
  const clock: Clock = {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const elapsedTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      listeners.forEach((listener) => listener());
    }
  }, 1000);

  const nodes = (markupText: string) => context.markup.nodes(markupText);

  /** The list, under the dock's header: the tools, the undo line and each question (null until the questions are drawn). */
  const view = () =>
    listView({ act: (action: Act, id?: string) => act(env, action, id), nodes, clock }, memo.model);

  /** Works the list out from the questions and draws it, keeping you at the end of the conversation if you were there. */
  function render() {
    memo.model = buildModel(context, memo);
    context.chatDock.redraw(() => {
      shell.redraw();
      unread.watchUnread();
    });
  }

  /** Looks at the bridge's questions; true when it got an answer (a failed look is told apart, so a pulse's counter can wait for a good one). */
  async function refresh() {
    if (!opts.loadQuestions) {
      return true;
    }
    try {
      const next = await opts.loadQuestions();
      if (!Array.isArray(next)) {
        return false;
      }
      const changed = JSON.stringify(next) !== JSON.stringify(memo.questions);
      memo.questions = next;
      if (changed) {
        render();
      }
      return true;
    } catch {
      return false; // the bridge may be down; try again on the next tick
    }
  }
  const env: ActEnv = { context, memo, render, refresh };

  /** The overlay's tick: every tick while a question waits for its answer, otherwise every SLOW_EVERY. */
  function poll(ticks: number) {
    const waiting = memo.questions.some(
      (question) => !question.dismissed && !(question.answers || []).length,
    );
    if (waiting || ticks % SLOW_EVERY === 0) {
      refresh();
    }
  }
  refresh();

  const { askView } = createAsk(context, memo, refresh);

  return {
    render,
    view,
    askView,
    refresh,
    poll,
    destroy: () => {
      clearTimeout(memo.undoTimer);
      clearInterval(elapsedTimer);
      unread.destroy();
      watch.stop();
    },
  };
}

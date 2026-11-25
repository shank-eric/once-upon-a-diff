/*
 * Questions, in the dock at the bottom of the panel (chat-dock.ts): the Ask
 * box sends one through opts.ask (to the bridge inbox),
 * and the story's questions and their answers (every step's, each labelled
 * with its chapter, the current chapter's marked) come back through
 * opts.loadQuestions on the overlay's tick: every 5s while one is waiting,
 * otherwise every 30s, and when the tab gets focus again.
 *
 * A question with no answer says where it stands under its line: queued, or
 * which session is working on it, for how long, and the last note it left
 * (once-upon asking). An answer nobody has read is marked New. It becomes
 * read, in the bridge, once it has been in view in the open dock for a moment
 * (READ_AFTER_MS), per answer: an older answer in view never reads a newer one off screen. The mark says which answer
 * the panel drew, not when the request arrived. Mark read and Mark all read do it by hand, and Mark unread holds an answer
 * unread (in the bridge) until one of those.
 *
 * Each exchange collapses to its question line and can be dismissed, and
 * Clear conversation dismisses every question in the story. Dismissed ones
 * hide behind "Show dismissed", with Restore, and the last dismissal can be
 * undone for a few seconds. opts.markQuestions saves those marks in the
 * bridge, so they hold after a reload and on the next poll.
 *
 * The list is drawn by view() from a model that render() works out when the questions change (the answers' markdown
 * included, as before: a file's pill goes on its first mention in a step), and the Ask box by askView().
 */
import { createReadWatch } from './question-list.ts';
import { act, mark } from './questions-act.ts';
import type { ActEnv } from './questions-act.ts';
import { createAsk } from './questions-ask.ts';
import { buildModel } from './questions-model.ts';
import { freshState } from './questions-state.ts';
import type { Act } from './questions-state.ts';
import { listView } from './questions-view.ts';
import { createUnreadWatch } from './questions-watch.ts';
import type { PanelContext } from '../host/context.ts';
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

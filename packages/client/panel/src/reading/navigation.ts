/*
 * Moving between steps (Prev, Next, the step list), and reporting where the
 * reviewer is (opts.onPosition): the step and the file at the top of the
 * screen, debounced.
 */
import type { Chapter } from '@once-upon-a-diff/contracts/types';
import type { PanelContext } from '../host/context.ts';
const POSITION_DEBOUNCE_MS = 1200;

/** Where the reviewer is: the step and the file at the top of the screen, reported (debounced) to opts.onPosition. */
function createPositionReporter(context: PanelContext, stepLabel: () => string) {
  const { state, opts, page } = context;
  let positionTimer: ReturnType<typeof setTimeout> | 0 = 0;
  let lastPosition = '';
  let topFile: string | null = null;
  function reportPosition() {
    if (!opts.onPosition) {
      return;
    }
    clearTimeout(positionTimer);
    positionTimer = setTimeout(() => {
      topFile = page.fileAtTop();
      const position = {
        step: state.n,
        chapter: stepLabel(),
        file: topFile,
      };
      const key = JSON.stringify(position);
      if (key === lastPosition) {
        return;
      }
      lastPosition = key;
      opts.onPosition!(position); // checked above, before the timer
    }, POSITION_DEBOUNCE_MS);
  }
  const onScroll = () => reportPosition();
  window.addEventListener('scroll', onScroll, { passive: true });

  function destroy() {
    clearTimeout(positionTimer);
    window.removeEventListener('scroll', onScroll);
  }

  return {
    reportPosition,
    destroy,
    get topFile() {
      return topFile;
    },
  };
}

export function createNavigation(context: PanelContext) {
  const { state, shell } = context;

  /** "Chapter 2: …" or "Overview": how questions and positions name the step. */
  function stepLabel() {
    const chapter = context.chapter();
    return chapter ? chapter.title : 'Overview';
  }

  /** After a step change: redraw, re-filter, report, and scroll to the step's first file. */
  function showStep({ restartClock }: { restartClock: boolean }) {
    if (restartClock) {
      context.reading.start();
    }
    shell.message('');
    context.saveState();
    context.body.render();
    context.filter.apply();
    reportPosition();
    if (state.n === 0) {
      window.scrollTo({ top: 0 });
    } else if ((context.chapter() as Chapter).files[0]) {
      context.scroll.scrollToFile((context.chapter() as Chapter).files[0].rel, true);
    }
  }

  function goToStep(step: number) {
    if (step < 0 || step > context.steps().length) {
      return;
    }
    const from = state.n;
    const left = from > 0 && step > from ? context.viewed.leftToMark(from) : [];
    if (step !== from) {
      context.reading.leave();
    }
    state.n = step;
    state.all = false;
    showStep({ restartClock: step !== from });
    if (left.length) {
      shell.message(context.viewed.leavingMessage(from, left));
    }
  }

  const position = createPositionReporter(context, stepLabel);
  const { reportPosition, destroy } = position;

  return {
    go: goToStep,
    stepLabel,
    reportPosition,
    /** The file at the top of the screen when the position was last reported. */
    get topFile() {
      return position.topFile;
    },
    destroy,
  };
}

export type Navigation = ReturnType<typeof createNavigation>;

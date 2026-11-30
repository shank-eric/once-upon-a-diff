/*
 * Watches the unread answers on the page: one that sits in view for READ_AFTER_MS, tab showing and dock open, counts as looked
 * at (createReadWatch).
 */
import type { createReadWatch } from '../question-list.ts';
import type { PanelContext } from '../../host/context.ts';

export function createUnreadWatch(
  context: PanelContext,
  watch: ReturnType<typeof createReadWatch>,
) {
  const { opts, shell } = context;
  const { $ } = shell;
  let observer: IntersectionObserver | null = null; // watches unread answers for coming into view

  function stopWatching() {
    observer?.disconnect();
    observer = null;
  }

  /** Is enough of this answer in the dock's scroll area to count as looked at (half of it, or half the area for a long one)? */
  const inView = (entry: IntersectionObserverEntry) =>
    entry.isIntersecting &&
    (entry.intersectionRatio >= 0.5 ||
      entry.intersectionRect.height >= (entry.rootBounds ? entry.rootBounds.height : Infinity) / 2);

  /**
   * Watches the unread answers on the page: one that sits in view for READ_AFTER_MS, tab showing and dock open, counts as
   * looked at (createReadWatch). Looks again after every draw and when the tab comes back; the answers' timers carry
   * over, so a redraw doesn't restart them.
   */
  function watchUnread() {
    stopWatching();
    const box = $('.ou-questions')?.parentElement;
    if (typeof IntersectionObserver === 'undefined' || !opts.markQuestions || !box) {
      watch.stop();
      return;
    }
    const targets = [...box.querySelectorAll<HTMLElement>('.ou-qa[data-qid] .ou-a[data-aat]')];
    const refOf = (target: Element) => ({
      question: target.closest('[data-qid]')?.getAttribute('data-qid') || '',
      at: target.getAttribute('data-aat') || '',
    });
    watch.keep(targets.map(refOf));
    if (!targets.length) {
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          watch.inView(refOf(entry.target), inView(entry));
        }
      },
      { root: box, threshold: [0, 0.5, 1] },
    );
    targets.forEach((target) => observer!.observe(target));
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      watchUnread();
    }
  };
  document.addEventListener('visibilitychange', onVisible);

  function destroy() {
    stopWatching();
    document.removeEventListener('visibilitychange', onVisible);
  }

  return { watchUnread, destroy };
}

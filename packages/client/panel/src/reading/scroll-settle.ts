/*
 * A long jump makes GitHub render the files it passes, which pushes the target down after the first scroll: look again
 * for a couple of seconds and scroll back onto it.
 */
import { scrollWindowTo, spot } from './scroll-flash.ts';
import type { Flash } from './scroll-flash.ts';

const SETTLE_DELAYS = [80, 200, 400, 700, 1100, 1600, 2200];
const SETTLE_SLACK_PX = 24;

export function createSettler(flash: Flash) {
  // A long jump makes GitHub render the files it passes, which pushes the target
  // down after the first scroll. So look again for ≈2s and scroll back onto it,
  // until it holds still or the reviewer scrolls.
  let settleToken = 0;
  function settle(getElement: () => Element | null | undefined, share?: number) {
    const mine = ++settleToken;
    let ours = true;
    const stop = () => {
      ours = false;
    };
    const events = ['wheel', 'touchstart', 'keydown', 'mousedown'];
    const listenerOptions = { passive: true, capture: true };
    for (const type of events) {
      window.addEventListener(type, stop, listenerOptions);
    }
    // (the mousedown of the click that started this has already happened, so only a new one stops it)
    SETTLE_DELAYS.forEach((delay, index) =>
      setTimeout(() => {
        const last = index === SETTLE_DELAYS.length - 1;
        if (mine === settleToken && ours) {
          const el = getElement();
          if (el && Math.abs(el.getBoundingClientRect().top - spot(share)) > SETTLE_SLACK_PX) {
            scrollWindowTo(el, share);
          }
          for (const row of flash.flashing()) {
            if (!row.hasAttribute('data-ou-flash')) {
              row.setAttribute('data-ou-flash', '');
            }
          }
        }
        if (last) {
          for (const type of events) {
            window.removeEventListener(type, stop, listenerOptions);
          }
        }
      }, delay),
    );
  }

  return { settle, destroy: () => settleToken++ };
}

export type Settler = ReturnType<typeof createSettler>;

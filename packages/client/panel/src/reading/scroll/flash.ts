/*
 * The highlight a jump leaves on its target rows, and the scroll that puts a target under GitHub's header.
 */
const FLASH_MS = 4000;
const HEADER_PX = 72;

/** Where on the screen a target goes: under the header, or a share of the window's height. */
export const spot = (share?: number) => (share ? window.innerHeight * share : HEADER_PX);

export function scrollWindowTo(el: Element, share?: number) {
  const top = el.getBoundingClientRect().top + window.scrollY - spot(share);
  window.scrollTo({ top: Math.max(0, top) });
}

export function createFlash() {
  // Highlight rows for a few seconds. GitHub's React view can swap a row for a new
  // element as it renders around the scroll, so the rows are found again (getElements) each time.
  let flashTimer: ReturnType<typeof setTimeout> | 0 = 0;
  let flashing: () => Element[] = () => [];
  function clearFlash() {
    for (const el of document.querySelectorAll('[data-ou-flash]')) {
      el.removeAttribute('data-ou-flash');
    }
  }
  function flash(getElements: Element[] | (() => Element[])) {
    const find = typeof getElements === 'function' ? getElements : () => getElements;
    clearFlash();
    flashing = find;
    for (const el of find()) {
      el.setAttribute('data-ou-flash', '');
    }
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashing = () => [];
      clearFlash();
    }, FLASH_MS);
  }

  function destroy() {
    clearTimeout(flashTimer);
  }

  return { flash, flashing: () => flashing(), destroy };
}

export type Flash = ReturnType<typeof createFlash>;

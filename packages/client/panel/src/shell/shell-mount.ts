/*
 * Putting the panel on the page and taking it off, and the keys a jump link answers to.
 */
import { hideUntilStyled } from '@once-upon-a-diff/ui-kit/dom';
import { createDrag } from '@once-upon-a-diff/ui-kit/drag';
import type { PanelContext } from '../host/context.ts';
import type { createElements } from './shell-elements.ts';

const MIN_WIDTH = 280;
const MAX_WIDTH_SHARE = 0.7;
const COLLAPSED_WIDTH = 36;

type Elements = ReturnType<typeof createElements>;

// a jump link is a <code role="link" tabindex="0">: Enter or Space on it does what a click does
export function answerLinkKeys(root: HTMLElement) {
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const link =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-rel]') : null;
    if (link && link === event.target) {
      event.preventDefault();
      link.click();
    }
  });
}

/** Put the panel on the page and dock it. */
export function mountPanel(context: PanelContext, els: Elements) {
  const { hostId } = context;
  const {
    host,
    root,
    shadow,
    pageTokens,
    pageStyle,
    shadowTokens,
    uiStyle,
    panelStyle,
    regionStyles,
  } = els;
  hideUntilStyled(host, [shadowTokens, pageStyle, uiStyle, panelStyle, ...regionStyles]);
  document.head.append(pageTokens, pageStyle);
  shadow.appendChild(root);
  document.body.appendChild(host);
  document.documentElement.classList.add(hostId + '-docked');
}

/** Take the panel off (the shell's `mounted` flag is cleared by the caller, so what is on the panel stays for a late answer) the page and undock it. */
export function unmountPanel(context: PanelContext, els: Elements) {
  const { hostId } = context;
  const { host, pageTokens, pageStyle } = els;
  host.remove();
  pageTokens.remove();
  pageStyle.remove();
  document.documentElement.classList.remove(hostId + '-docked');
  document.documentElement.style.removeProperty('--ou-w');
}

/** The panel's docked width (the collapsed strip, or the dragged width kept between the limits). */
export function setPanelWidth(context: PanelContext, width: number) {
  const { state } = context;
  state.width = Math.round(
    Math.min(Math.max(width, MIN_WIDTH), window.innerWidth * MAX_WIDTH_SHARE),
  );
  document.documentElement.style.setProperty(
    '--ou-w',
    (state.collapsed ? COLLAPSED_WIDTH : state.width) + 'px',
  );
}

/** Dragging the panel's left edge resizes it: the drag's handlers go on the grip. */
export function createResizer(
  context: PanelContext,
  root: HTMLElement,
  setWidth: (width: number) => void,
) {
  const { opts, state } = context;
  return createDrag({
    onStart: () => root.classList.add('ou-dragging'),
    onMove: (event) => setWidth(window.innerWidth - event.clientX),
    onEnd: () => {
      context.saveState();
      opts.onLayout?.({ width: state.width });
      root.classList.remove('ou-dragging');
    },
  });
}

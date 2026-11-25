/*
 * The panel's frame: the host element and its shadow root, the toolbar
 * (status light, Hide story, Prev, Next, close), the note line, the body and
 * the questions dock, plus the message line, docking width and collapse. The parts draw what is theirs (the light, the checks,
 * the dock) through their views; the frame draws the rest.
 */
import { render } from '/assets/preact.mjs';
import { stopKeyEvents } from '@once-upon-a-diff/ui-kit/dom';
import { createElements } from './shell-elements.ts';
import {
  answerLinkKeys,
  createResizer,
  mountPanel,
  setPanelWidth,
  unmountPanel,
} from './shell-mount.ts';
import { frameView } from './shell-frame.ts';
import { createView } from '../state/store.ts';
import type { PanelContext } from '../host/context.ts';

const MESSAGE_MS = 8000;

export function createShell(context: PanelContext) {
  const { opts, state } = context;
  const els = createElements(context);
  const { host, root, $ } = els;

  let messageText = '';
  let messageTimer: ReturnType<typeof setTimeout> | 0 = 0;
  let mounted = true;

  const drag = createResizer(context, root, setWidth); // resize by dragging the left edge

  const actions = { drag, toggleCollapsed, close, messageText: () => messageText };

  // the frame is drawn here, before any part is built: they take hold of its elements (the dock, the note, the light) when they are
  const view = createView(() => render(frameView(context, actions), root));
  view.update();

  /** Draws the panel again from the parts' data (a part's data changed). Done by the time it returns. */
  function redraw() {
    if (mounted) {
      view.update();
    }
  }

  /** A line under the toolbar for a few seconds ('' clears it). */
  function message(text: string | null | undefined) {
    if (!mounted) {
      return; // a late answer after the panel was closed
    }
    clearTimeout(messageTimer);
    messageText = text || '';
    redraw();
    if (text) {
      messageTimer = setTimeout(() => {
        messageText = '';
        redraw();
      }, MESSAGE_MS);
    }
  }

  function setWidth(width: number) {
    setPanelWidth(context, width);
  }
  function setCollapsed(collapsed: boolean) {
    state.collapsed = collapsed;
    root.classList.toggle('ou-collapsed', collapsed);
    redraw(); // the toggle's label
    setWidth(state.width);
  }
  function toggleCollapsed() {
    context.count('panel.collapse');
    setCollapsed(!state.collapsed);
    context.saveState();
  }
  function close() {
    context.count('panel.close');
    context.destroy();
    if (opts.onClose) {
      opts.onClose();
    }
  }

  const onResize = () => setWidth(state.width);
  window.addEventListener('resize', onResize);

  answerLinkKeys(root);

  /** Keep the host page's keyboard shortcuts out of the panel while typing. */
  const isolateKeys = () => stopKeyEvents(root);

  const mount = () => mountPanel(context, els);

  /** Take the panel off the page and undock it. */
  function unmount() {
    mounted = false; // what is on the panel stays as it was, for a late answer to write into
    unmountPanel(context, els);
  }

  return {
    host,
    root,
    $,
    message,
    setWidth,
    setCollapsed,
    isolateKeys,
    mount,
    unmount,
    redraw,
    clearMessageTimer: () => clearTimeout(messageTimer),
    stopResizing: () => window.removeEventListener('resize', onResize),
  };
}

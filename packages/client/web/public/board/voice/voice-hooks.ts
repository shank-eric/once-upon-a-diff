import { useEffect, useLayoutEffect, useRef, useState } from '/assets/preact.mjs';
import { remember, stored } from '/assets/local/stored.ts';
import { createDrag } from '/assets/ui-kit/drag.ts';

export const OPEN_KEY = 'ou-board-voice-open';
const WIDTH_KEY = 'ou-board-voice-width';
export const MIN_WIDTH = 260;
const MAX_SHARE = 0.6;
const KEY_STEP = 16;
/** How near the bottom still counts as at the bottom, in px. */
const BOTTOM_SLACK = 8;

/** A width kept between the least the panel is usable at and the share of the window it may take. */
export const clampWidth = (width: number, viewport: number) =>
  Math.round(Math.min(Math.max(width, MIN_WIDTH), Math.max(viewport * MAX_SHARE, MIN_WIDTH)));

/** Whether a scroller is at its bottom (so a new line should scroll into view). */
export const nearBottom = (scrollHeight: number, scrollTop: number, clientHeight: number) =>
  scrollHeight - scrollTop - clientHeight < BOTTOM_SLACK;

export function usePanelState() {
  const [open, setOpen] = useState(() => stored(OPEN_KEY, false, (text) => text === 'true'));
  const [peek, setPeek] = useState(false);
  const [width, setWidth] = useState<number | null>(() =>
    stored<number | null>(WIDTH_KEY, null, (text) => {
      const saved = Number.parseInt(text);
      return Number.isFinite(saved) ? saved : null;
    }),
  );
  const panel = useRef<HTMLElement | null>(null);
  const grip = useRef<HTMLElement | null>(null);
  const lines = useRef<HTMLElement | null>(null);
  /** The conversation was at its bottom when last looked at, so a new line scrolls into view. */
  const stick = useRef(true);
  const widthNow = useRef(width);
  return { open, setOpen, peek, setPeek, width, setWidth, panel, grip, lines, stick, widthNow };
}

type PanelState = ReturnType<typeof usePanelState>;

export function widthSetters(state: Pick<PanelState, 'setWidth' | 'widthNow'>) {
  const resize = (next: number) => {
    state.widthNow.current = next;
    state.setWidth(next);
  };
  const saveWidth = () => {
    if (state.widthNow.current !== null) {
      remember(WIDTH_KEY, String(state.widthNow.current));
    }
  };
  return { resize, saveWidth };
}

/** The effects that keep the page's root and the grip in step with the panel: a peek lasts only while collapsed, the stylesheet makes room beside the board from the root, and the grip reports its width. */
export function usePanelEffects(parts: {
  root: HTMLElement;
  hasVoice: boolean;
  collapsed: boolean;
  shown: boolean;
  state: PanelState;
}) {
  const { root, hasVoice, collapsed, shown, state } = parts;
  const { width, setPeek, grip, panel } = state;
  // a peek only lasts while the panel is collapsed
  useEffect(() => {
    if (!collapsed) {
      setPeek(false);
    }
  }, [collapsed]);

  // the stylesheet makes room beside the board, and sizes the panel, from the board's own element
  useLayoutEffect(() => {
    root.classList.toggle('ou-board-has-voice', hasVoice);
    root.classList.toggle('ou-board-pushed', shown);
    if (width === null) {
      root.style.removeProperty('--ou-voice-width');
    } else {
      root.style.setProperty('--ou-voice-width', `${width}px`);
    }
  }, [root, hasVoice, shown, width]);

  // the grip reports the width it is at
  useLayoutEffect(() => {
    if (grip.current && panel.current) {
      grip.current.setAttribute(
        'aria-valuenow',
        String(Math.round(panel.current.getBoundingClientRect().width)),
      );
    }
  }, [shown, width]);
}

/** A new line (a new last key) scrolls the conversation to the bottom if it was there; otherwise it stays where it is. */
export function useStickToBottom(shown: boolean, state: PanelState, keys: string[]) {
  const { lines, stick } = state;
  const lastKey = keys.at(-1);
  useLayoutEffect(() => {
    if (!shown) {
      stick.current = true;
    } else if (lines.current && stick.current) {
      lines.current.scrollTop = lines.current.scrollHeight;
    }
  }, [shown, keys.length, lastKey]);
}

/** One drag for the life of the panel; its end saves the width (what it calls is a setter and a ref, so the first render's closures stay right). */
export function usePanelDrag(
  shown: boolean,
  resize: (next: number) => void,
  saveWidth: () => void,
) {
  const drag = useRef<ReturnType<typeof createDrag> | null>(null);
  drag.current ??= createDrag({
    primary: true,
    onMove: (event) => resize(clampWidth(window.innerWidth - event.clientX, window.innerWidth)),
    onEnd: () => saveWidth(),
  });
  // the grip is gone (voice paused, ended or off) mid-drag, so no pointerup will come: end the drag here
  useLayoutEffect(() => {
    if (!shown) {
      drag.current?.end();
    }
  }, [shown]);
  return drag;
}

export function gripKeysOf(
  state: Pick<PanelState, 'panel' | 'widthNow'>,
  resize: (next: number) => void,
  saveWidth: () => void,
) {
  return (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
      return;
    }
    event.preventDefault();
    const current = state.panel.current
      ? state.panel.current.getBoundingClientRect().width
      : MIN_WIDTH;
    const base =
      state.widthNow.current === null ? current : Math.min(state.widthNow.current, current);
    resize(
      clampWidth(base + (event.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP), window.innerWidth),
    );
    saveWidth();
  };
}

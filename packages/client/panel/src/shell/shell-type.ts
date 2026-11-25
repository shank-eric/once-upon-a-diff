/*
 * What the rest of the panel holds of the frame (host/context.ts names it). Written out, importing no value, so the context and the
 * frame's modules are not an import cycle.
 */
export interface Shell {
  host: HTMLDivElement;
  root: HTMLElement;
  /** The panel's element for selector, or null. The frame's own (.ou-title, .ou-body...) are always there. */
  $: <T extends HTMLElement = HTMLElement>(selector: string) => T | null;
  message: (text: string | null | undefined) => void;
  setWidth: (width: number) => void;
  setCollapsed: (collapsed: boolean) => void;
  isolateKeys: () => void;
  mount: () => void;
  unmount: () => void;
  redraw: () => void;
  clearMessageTimer: () => void;
  stopResizing: () => void;
}

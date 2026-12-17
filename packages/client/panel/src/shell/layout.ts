// Kept in the bridge's prefs.json, so the GitHub page and the local page share it; laid over a story's own saved sizes.
import type { Layout } from '@once-upon-a-diff/contracts/types';
import type { InitialUi } from '../state/initial-ui.ts';

const size = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A story's saved state with the layout's sizes over it (a layout of null leaves it as it is). */
export function withLayout(saved: InitialUi, layout: Layout | null | undefined): InitialUi {
  return {
    ...saved,
    ...(size(layout?.width) && { width: layout.width }),
    ...(size(layout?.chatHeight) && { chatHeight: layout.chatHeight }),
  };
}

const MIN_DOCK_HEIGHT = 120;
const MAX_DOCK_SHARE = 0.8; // of the panel's height

/** A panel with no height yet (not laid out) has nothing to keep it within, so only the minimum applies. */
export function dockHeightWithin(height: number, panelHeight: number): number {
  const max = panelHeight > 0 ? Math.max(MIN_DOCK_HEIGHT, panelHeight * MAX_DOCK_SHARE) : Infinity;
  return Math.round(Math.min(Math.max(height, MIN_DOCK_HEIGHT), max));
}

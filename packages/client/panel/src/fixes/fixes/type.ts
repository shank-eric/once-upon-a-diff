/*
 * What the rest of the panel holds of the fix-before-push part (host/context.ts names it). Written out, importing no value, so
 * the context and the part's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';

export interface Fixes {
  view: () => VNode | null;
  refresh: () => Promise<boolean>;
  canAdd: () => boolean;
  sendNotes: () => Promise<void>;
}

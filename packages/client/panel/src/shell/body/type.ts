/*
 * What the rest of the panel holds of the body (host/context.ts names it). Written out, importing no value, so the context and the
 * body's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';

export interface Body {
  render: () => void;
  view: () => VNode | null;
  ready: () => boolean;
}

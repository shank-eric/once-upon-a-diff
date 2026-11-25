/*
 * What the rest of the panel holds of the questions part (host/context.ts names it). Written out, importing no value, so the
 * context and the part's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';

export interface Questions {
  render: () => void;
  view: () => VNode | null;
  askView: () => VNode;
  refresh: () => Promise<boolean>;
  poll: (ticks: number) => void;
  destroy: () => void;
}

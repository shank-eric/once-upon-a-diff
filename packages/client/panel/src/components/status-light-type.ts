/*
 * What the rest of the panel holds of the status light part (host/context.ts names it). Written out, importing no value, so the
 * context and the part's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { StatusLightHealth } from './status-light.ts';

export interface StatusLight {
  readonly current: StatusLightHealth | null;
  refresh: () => Promise<void>;
  lightView: () => VNode;
  healthView: () => VNode;
  hintView: () => VNode;
  whoView: () => VNode;
}

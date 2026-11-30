/*
 * What the rest of the panel holds of the scroller (host/context.ts names it). Written out, importing no value, so the context and
 * the scroller's modules are not an import cycle.
 */
import type { LineRef, Side } from '@once-upon-a-diff/terms/line-refs';

export interface Scroller {
  jumpTo: (rel: string, line?: LineRef | null) => Promise<void>;
  scrollToFile: (rel: string, quiet?: boolean) => boolean;
  scrollToLine: (rel: string, side: Side, startLine: number, endLine?: number) => boolean;
  destroy: () => void;
}

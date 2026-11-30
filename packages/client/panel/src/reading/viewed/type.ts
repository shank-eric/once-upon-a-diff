/*
 * What the rest of the panel holds of the viewed tracker (host/context.ts names it). Written out, importing no value, so the
 * context and the tracker's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { StepProgress } from '../read-checks.ts';
import type { FileBlock } from '../../host/host.ts';

export interface ViewedTracker {
  compute: (fresh?: boolean) => boolean;
  render: () => void;
  toggle: (rel: string) => void;
  progressOf: (step: number, blocks: Map<string, FileBlock>) => StepProgress;
  leftToMark: (step: number) => string[];
  leavingMessage: (step: number, left: string[]) => string;
  fileMark: (
    rel: string,
    tagged: boolean,
  ) => { text: string; early: boolean; title: string } | null;
  markButton: (rel: string, short: boolean) => VNode;
  stepProgress: (step: number) => { text: string; done: boolean; title: string } | null;
  boxes: () => VNode[];
  destroy: () => void;
}

// One click, one file: nothing ticks Viewed on its own, on a step change, in bulk or for any other file.
import { baseName, capitalize } from '@once-upon-a-diff/terms/text';
import { markViewedNode } from '../../components/mark-viewed-node.ts';
import { progressOf } from './progress.ts';
import { readSnapshot } from './snapshot.ts';
import type { Snapshot } from './snapshot.ts';
import { toggleViewed } from './toggle.ts';
import { boxes, fileMark, stepProgress } from './view.ts';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { PanelContext } from '../../host/context.ts';
import type { FileBlock } from '../../host/host.ts';

export function createViewedTracker(context: PanelContext) {
  const { story, page, shell } = context;

  let snapshot: Snapshot | null = null;
  let lastKey = '';

  /** Draws nothing itself: render() does, and a step change, which draws anyway, calls this first with `fresh`. */
  function compute(fresh = false): boolean {
    snapshot = readSnapshot(context, fresh, snapshot);
    const { step, states, early, earlyList, progress, rows } = snapshot;
    const key = JSON.stringify([step, [...states], [...early], earlyList, progress, rows]);
    const changed = key !== lastKey;
    lastKey = key;
    return changed;
  }

  /** Redraws the viewed marks from the page's Viewed toggles. */
  function render() {
    if (compute()) {
      shell.redraw();
    }
  }

  // Classic /files ticks a checkbox (no attribute change), and Refined GitHub's batch
  // helpers click many toggles at once, so also look again shortly after any click or change.
  const rechecks = new Set<ReturnType<typeof setTimeout>>();
  const later = (millis: number) => {
    const handle = setTimeout(() => {
      rechecks.delete(handle);
      render();
    }, millis);
    rechecks.add(handle);
  };
  const recheck = () => {
    later(300);
    later(1200);
  };
  document.addEventListener('change', recheck, true);
  document.addEventListener('click', recheck, true);

  const toggle = (rel: string) => toggleViewed(context, rel, recheck);

  const markButton = (rel: string, short: boolean): VNode =>
    markViewedNode(rel, short, snapshot ? snapshot.states.get(rel) === true : null, () => {
      context.count('panel.viewed.mark');
      toggle(rel);
    });

  /** The step's files left to mark viewed, said when they move on from it. */
  function leftToMark(step: number): string[] {
    return progressOf(context, step, page.blocksByPath()).unviewed;
  }
  const leavingMessage = (step: number, left: string[]) =>
    `${capitalize(story.chapterName(step))} still has ${left.length} to mark viewed: ${left.map(baseName).join(', ')}. No rush: Prev goes back, or tick them later.`;

  function destroy() {
    document.removeEventListener('change', recheck, true);
    document.removeEventListener('click', recheck, true);
    rechecks.forEach(clearTimeout); // a look that comes after the panel is gone would read a page nobody draws for
    rechecks.clear();
  }

  return {
    compute,
    render,
    toggle,
    progressOf: (step: number, blocks: Map<string, FileBlock>) => progressOf(context, step, blocks),
    leftToMark,
    leavingMessage,
    fileMark: (rel: string, tagged: boolean) => fileMark(context, snapshot, rel, tagged),
    markButton,
    stepProgress: (step: number) => stepProgress(snapshot, step),
    boxes: () => boxes(context, snapshot),
    destroy,
  };
}

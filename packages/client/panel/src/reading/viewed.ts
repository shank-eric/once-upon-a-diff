/*
 * Viewed progress: which of a chapter's "Mark viewed" files are ticked, read
 * from the page's own Viewed toggle (GitHub's, or the local page's), and the
 * Mark viewed button. Files that come back in a later chapter, or were
 * finished in an earlier one, don't count.
 *
 * The tracker reads the toggles into a snapshot (compute) and the panel draws from it: a file's "✓ viewed" or "⚠ viewed early",
 * the Mark viewed buttons, the step list's progress, and the progress and early boxes under the story's first heading.
 *
 * The panel clicks a Viewed toggle in one place only (toggle below): the
 * reviewer clicked that file's Mark viewed button, or its "Viewed ✓" to
 * untick it. One click, one file: nothing ticks Viewed on its own, on a step
 * change, in bulk or for any other file.
 */
import { baseName, capitalize } from '@once-upon-a-diff/terms/text';
import { markViewedNode } from '../components/mark-viewed-node.ts';
import { progressOf } from './viewed-progress.ts';
import { readSnapshot } from './viewed-snapshot.ts';
import type { Snapshot } from './viewed-snapshot.ts';
import { toggleViewed } from './viewed-toggle.ts';
import { boxes, fileMark, stepProgress } from './viewed-view.ts';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { PanelContext } from '../host/context.ts';
import type { FileBlock } from '../host/host.ts';

export function createViewedTracker(context: PanelContext) {
  const { story, page, shell } = context;

  let snapshot: Snapshot | null = null;
  let lastKey = '';

  /**
   * Reads the page's Viewed toggles into the snapshot (viewed-snapshot.ts), and tells the reading part what they say. True when what
   * the panel draws changed. It draws nothing itself: render() does that, and a step change, which draws anyway, calls this first
   * with `fresh`.
   */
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

  /** The Mark viewed button for a file, as a node. */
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

/*
 * Expanding a file's diff to a line. A file or line link in the panel is the
 * only thing that clicks expand controls: the file's own expand toggle if it's
 * collapsed (Viewed and large files collapse), "Load diff", then the hunk
 * expanders until the line is on the page. GitHub fetches the lines with the
 * page's own settings, so ?w=1 holds. Never a step change on its own.
 *
 * expandDirOf and expandStep have no DOM, so node tests can use them.
 */
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { PanelContext } from '../host/context.ts';

export { expandDirOf, type ExpandDir } from '../host/diff-types.ts';
import type { ExpandDir, ExpandRow } from '../host/diff-types.ts';

/**
 * The next expand control to click to bring `line` into a file's diff.
 * rows is the file's table in page order: {gap: ['up', 'down', 'all']} for a hunk row
 * (the expand controls it has, maybe none), or {n} for a drawn row (n is its line number
 * on the wanted side, or null when it has none there, like an added row on the old side).
 * Returns {at, dir, far}: the gap row's index, the control, and how far the line is from
 * the drawn line that control opens from. null when no gap holds the line.
 */
export function expandStep(
  rows: ExpandStepRow[],
  line: number,
): { at: number; dir: ExpandDir; far: number } | null {
  for (let i = 0; i < rows.length; i++) {
    const directions = rows[i].gap;
    if (!directions) {
      continue;
    }
    const before = drawnLineNear(rows, i, -1, 0);
    const after = drawnLineNear(rows, i, 1, Infinity);
    const gapHoldsLine = before < line && line < after;
    if (!gapHoldsLine) {
      continue;
    }
    const fromAbove = line - before;
    const fromBelow = after - line;
    const dir = controlFor(directions, fromAbove, fromBelow);
    return dir && { at: i, dir, far: distanceOpened(dir, fromAbove, fromBelow) };
  }
  return null;
}

/** A row of a file's table for expandStep: a gap row's controls, or a drawn row's line number. */
type ExpandStepRow = { gap?: readonly string[]; n?: number | null };

/** The line number of the nearest drawn row from row `from` going `step` rows at a time (-1 up, 1 down), or `none` when there is none. */
function drawnLineNear(rows: ExpandStepRow[], from: number, step: 1 | -1, none: number): number {
  for (let j = from + step; j >= 0 && j < rows.length; j += step) {
    if (!rows[j].gap && rows[j].n != null) {
      return rows[j].n as number;
    }
  }
  return none;
}

/** How far the line is from the drawn line the control opens from ("all" opens from the nearer one). */
function distanceOpened(dir: ExpandDir, fromAbove: number, fromBelow: number): number {
  if (dir === 'all') {
    return Math.min(fromAbove, fromBelow);
  }
  return dir === 'up' ? fromBelow : fromAbove;
}

/**
 * The control to click on a gap whose line is `fromAbove` lines under the drawn line above it and `fromBelow` over the
 * one below it, or null when the gap has none. "down" opens the lines under the drawn line above the gap, "up" the
 * lines over the one below it; with both it opens from the nearer side.
 */
function controlFor(
  directions: readonly string[],
  fromAbove: number,
  fromBelow: number,
): ExpandDir | null {
  const canUp = directions.includes('up');
  const canDown = directions.includes('down');
  if (directions.includes('all')) {
    return 'all';
  }
  if (canUp && canDown) {
    return fromAbove <= fromBelow ? 'down' : 'up';
  }
  if (canUp) {
    return 'up';
  }
  return canDown ? 'down' : null;
}

/** A line farther than this from the nearest drawn line opens the whole file in one click, where the page has a button for that. */
export const EXPAND_ALL_FAR = 60;

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function waitFor<T>(test: () => T, milliseconds: number): Promise<T> {
  for (const end = Date.now() + milliseconds; Date.now() < end; await pause(100)) {
    const value = test();
    if (value) {
      return value;
    }
  }
  return test();
}

/** One click on whichever expander moves the diff toward `line`: false when it can't (no block, no step, an unsafe control, nothing moved). */
async function clickExpander(
  page: PanelContext['page'],
  target: { rel: string; sha: string; side: Side; line: number },
): Promise<boolean> {
  const { rel, sha, side, line } = target;
  const block = page.blockOf(rel);
  if (!block) {
    return false;
  }
  const tableRows = [...block.el.querySelectorAll('tr')];
  const rows = tableRows.map((row) => page.rowModel(row, sha, side));
  const step = expandStep(rows, line);
  if (!step) {
    return false;
  }
  const allButton = step.far > EXPAND_ALL_FAR ? page.expandAllButton(block.el) : null;
  const gapRow = rows[step.at] as Extract<ExpandRow, { gap: ExpandDir[] }>; // expandStep only stops at a gap
  const control = allButton || gapRow.controls[step.dir];
  if (!page.isSafeToClick(control)) {
    return false;
  }
  const labelBefore = page.labelOf(control);
  control.click();
  const moved = await waitFor(() => {
    const current = page.blockOf(rel);
    return (
      current &&
      (!control.isConnected ||
        current.el.querySelectorAll('tr').length !== tableRows.length ||
        page.labelOf(control) !== labelBefore)
    );
  }, 8000);
  return !!moved;
}

async function unfoldFile(
  page: PanelContext['page'],
  rel: string,
  block: NonNullable<ReturnType<PanelContext['page']['blockOf']>>,
  live: () => boolean,
) {
  const toggle = page.collapsedToggle(block.el);
  if (toggle) {
    toggle.click();
    await waitFor(() => {
      const current = page.blockOf(rel);
      return current && !page.collapsedToggle(current.el) && current.el.querySelector('tr');
    }, 6000);
  }
  const reloaded = page.blockOf(rel);
  const loadButton = reloaded && page.loadDiffButton(reloaded.el);
  if (live() && loadButton) {
    loadButton.click();
    await waitFor(() => {
      const current = page.blockOf(rel);
      return current && !page.loadDiffButton(current.el) && current.el.querySelector('tr');
    }, 10000);
  }
}

/** expandTo, for one panel. A newer call (or cancel) makes an older one stop between clicks. */
export function createExpander(context: PanelContext) {
  const { page } = context;
  let token = 0;

  /**
   * Open a file (and, with a line, the hunks around it) until the line is drawn.
   * Clicks only the file's expand toggle, Load diff and hunk expanders, so Viewed stays as it is.
   * Resolves to true when the file (or line) is on the page, false when it can't get there.
   */
  /** side is null only without a line. */
  async function expandTo(rel: string, side: Side | null, line: number | null): Promise<boolean> {
    const mine = ++token;
    const live = () => mine === token && context.shell.host.isConnected;
    const sha = context.story.pathToSha.get(rel);
    const block = page.blockOf(rel);
    if (!block || !sha) {
      return false;
    }
    await unfoldFile(page, rel, block, live);
    if (line == null) {
      return live();
    }
    for (let attempt = 0; attempt < 40 && live(); attempt++) {
      if (page.isDrawn(page.lineCell(rel, side as Side, line))) {
        return true;
      }
      if (!(await clickExpander(page, { rel, sha, side: side as Side, line }))) {
        return false;
      }
    }
    return live() && page.isDrawn(page.lineCell(rel, side as Side, line));
  }

  return {
    expandTo,
    /** The latest expandTo's number: a jump that waited on it checks it's still the latest. */
    get token() {
      return token;
    },
    cancel() {
      token++;
    },
  };
}

export type Expander = ReturnType<typeof createExpander>;

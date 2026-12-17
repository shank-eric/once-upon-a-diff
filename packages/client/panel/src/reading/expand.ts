// Only a file or line link in the panel clicks expand controls, never a step change on its own.
// GitHub fetches the lines with the page's own settings, so ?w=1 holds.
import type { Side } from '@once-upon-a-diff/terms/line-refs';
import type { PanelContext } from '../host/context.ts';

export { expandDirOf, type ExpandDir } from '../host/diff-types.ts';
import type { ExpandDir, ExpandRow } from '../host/diff-types.ts';

/** `n` is null for a drawn row with no line on the wanted side, like an added row on the old side. */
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

/** "down" opens the lines under the drawn line above the gap, "up" those over the one below; with both it opens from the nearer side. */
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

  /** Clicks only the file's expand toggle, Load diff and hunk expanders, so Viewed stays as it is. */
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

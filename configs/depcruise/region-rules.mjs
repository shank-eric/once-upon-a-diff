import { rule } from './shared.mjs';

const BOARD_REGIONS = ['header', 'columns', 'backlog', 'worktrees', 'voice'];

// regions: sibling folders of one feature that do not import each other, nor the composition root above them
const REGION_SETS = [
  {
    name: 'panel',
    root: 'packages/client/panel/src',
    regions: ['ask', 'drafts', 'fixes', 'reading', 'rebuild', 'shots'],
    top: 'packages/client/panel/src/shell/overlay/index\\.ts',
  },
  {
    name: 'board',
    root: 'packages/client/web/public/board',
    regions: BOARD_REGIONS,
    top: 'packages/client/web/public/board\\.ts',
  },
];
export const regionRules = REGION_SETS.flatMap(({ name, root, regions, top }) => {
  const any = `^${root}/(${regions.join('|')})/`;
  return [
    rule(
      `${name}-regions-apart`,
      'regions do not import each other: a region takes what it shares from the feature’s shared files, and the page or panel composes the regions',
      { path: any },
      { path: any, pathNot: `^${root}/$1/` },
    ),
    rule(
      `${name}-region-not-the-root`,
      'the composition root imports the regions: a region does not import it',
      { path: any },
      { path: `^${top}$` },
    ),
  ];
});

// the board's shared files sit below its regions and its page
export const boardSharedRule = rule(
  'board-shared-below-the-regions',
  'board/shared.ts and board/worktree-text.ts sit below the regions and board.ts, which import them',
  { path: '^packages/client/web/public/board/(shared|worktree-text)\\.ts$' },
  {
    path: `^packages/client/web/public/board(\\.ts$|/(${BOARD_REGIONS.join('|')})/)`,
  },
);

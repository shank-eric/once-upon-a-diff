/** The board's remembered settings: the Idle, Someday and Worktrees lanes' folds, the repo headings' folds, whether PRs waiting on their author are hidden, the tabs, and the repo filter. */
import { useSetting } from '/assets/board/shared.ts';

const isOpen = (text: string) => text !== 'false';
const isTrue = (text: string) => text === 'true';
const asText = (value: unknown) => String(value);

export function useBoardSettings() {
  const [laneFilter, setLaneFilter] = useSetting('ou-board-filter', '', String, asText);
  const [idleOpen, setIdleOpen] = useSetting('ou-board-idle-open', true, isOpen, asText);
  const [somedayOpen, setSomedayOpen] = useSetting('ou-board-someday-open', false, isTrue, asText);
  const [treesOpen, setTreesOpen] = useSetting('ou-board-worktrees-open', true, isOpen, asText);
  const [hideOnAuthor, setHideOnAuthor] = useSetting(
    'ou-board-hide-on-author',
    false,
    isTrue,
    asText,
  );
  const [tabs, setTabs] = useSetting('ou-board-tabs', false, isTrue, asText);
  /** A repo heading's fold in a column is remembered, as "<column>/<heading>". */
  const [collapsed, setCollapsed] = useSetting(
    'ou-board-collapsed-lanes',
    new Set<string>(),
    (text) => {
      const saved = JSON.parse(text);
      return new Set<string>(
        Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [],
      );
    },
    (ids) => JSON.stringify([...ids]),
  );
  return {
    laneFilter,
    setLaneFilter,
    idleOpen,
    setIdleOpen,
    somedayOpen,
    setSomedayOpen,
    treesOpen,
    setTreesOpen,
    hideOnAuthor,
    setHideOnAuthor,
    tabs,
    setTabs,
    collapsed,
    setCollapsed,
  };
}

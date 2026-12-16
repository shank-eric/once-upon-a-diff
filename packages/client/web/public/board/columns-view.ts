import { html } from '/assets/preact.mjs';
import type { BoardCard, BoardData } from '/assets/types.ts';
import type { Api } from '/assets/board/shared.ts';
import type { ColumnsView } from '/assets/board/columns/columns.ts';
import type { arrange } from '/assets/board/columns/layout.ts';
import { Card } from '/assets/board/columns/card.ts';
import {
  BacklogCard,
  type useAddPanel,
  type useBacklogDnd,
} from '/assets/board/backlog/backlog.ts';
import type { useBoardSettings } from '/assets/board/settings.ts';

export function columnsView(parts: {
  layout: ReturnType<typeof arrange>;
  data: BoardData;
  now: number;
  api: Api;
  settings: ReturnType<typeof useBoardSettings>;
  add: ReturnType<typeof useAddPanel>;
  dnd: ReturnType<typeof useBacklogDnd>;
}): ColumnsView {
  const { layout, data, now, api, settings, add, dnd } = parts;
  const { collapsed, hideOnAuthor, idleOpen, somedayOpen } = settings;
  return {
    layout,
    now,
    api,
    blank: data.blank,
    editors: data.editors,
    collapsed,
    onFold: (id) => {
      api.count('board.lane.toggle');
      const next = new Set(collapsed);
      if (!next.delete(id)) {
        next.add(id);
      }
      settings.setCollapsed(next);
    },
    hideOnAuthor,
    tabs: settings.tabs,
    onToggleAuthors: () => settings.setHideOnAuthor(!hideOnAuthor),
    idleOpen,
    onToggleIdle: () => {
      api.count('board.idle.toggle');
      settings.setIdleOpen(!idleOpen);
    },
    somedayOpen,
    onToggleSomeday: () => {
      api.count('board.someday.toggle');
      settings.setSomedayOpen(!somedayOpen);
    },
    renderCard: (card: BoardCard) =>
      card.kind === 'backlog'
        ? html`<${BacklogCard} key=${card.id} card=${card} now=${now} api=${api} dnd=${dnd.cardDnd(card)} />`
        : html`<${Card} key=${card.id} card=${card} now=${now} api=${api} />`,
    slots: { backlog: { head: add.head, form: add.form, listProps: dnd.listProps } },
  };
}

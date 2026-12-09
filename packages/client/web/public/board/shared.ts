/*
 * What the board's regions share, drawn by Preact (ADR-14): small components and hooks that more than one region uses (the
 * worktree row, a link that brings an iTerm tab forward), the helpers they read, and the
 * `Api` the board root hands every region: the bridge's typed client, the latest board and a way to poll again. A region
 * imports this file and never another region.
 */
import { html, useState } from '/assets/preact.mjs';
import type { Client } from '/assets/bridge-client/client.ts';
import { ROUTES } from '/assets/contracts/routes.ts';
import { remember, stored } from '/assets/local/stored.ts';
import { compactAge } from '/assets/terms/time.ts';
import { ActionButton, useBusy } from '/assets/ui-kit/components/action-button.ts';
import { Chips } from '/assets/ui-kit/components/chip.ts';
import { cleanupConfirm, worktreeChips } from '/assets/board/worktree-text.ts';
import type { BoardCard, BoardData, BoardWorktree } from '/assets/types.ts';
import type { ActionName } from '/assets/terms/usage-actions.ts';

/** What every region needs to talk to the bridge: the typed client, the board as last polled, and a poll now. */
export type Api = {
  bridge: Client;
  board: BoardData;
  refresh: () => Promise<void>;
  /** counts one UI-only action for the usage capture (names only, from the contracts package's list) */
  count: (name: ActionName) => void;
};

/** A setting the board remembers in localStorage: its value and a setter that saves it (a choice that cannot be saved is just not remembered). */
export function useSetting<T>(
  key: string,
  fallback: T,
  parse: (text: string) => T,
  format: (value: T) => string,
): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => stored(key, fallback, parse));
  return [
    value,
    (next: T) => {
      setValue(next);
      remember(key, format(next));
    },
  ];
}

/** Whether this is a touch screen, where a tap on a card raises nothing (there is no tab to raise). */
export const isTouch = () => matchMedia('(hover: none) and (pointer: coarse)').matches;

/** A session's title from the board, for the confirmation boxes. */
export function titleOf(board: BoardData, session: string): string {
  const view = board.lanes
    .flatMap((lane) => lane.cards.flatMap((card) => card.sessions))
    .find((one) => one.id === session);
  return (
    view?.title ??
    board.listeners.flatMap((entry) => entry.candidates).find((one) => one.id === session)?.title ??
    'that session'
  );
}

/** Brings a session's iTerm tab to the front; the bridge finds the tab itself, which takes most of a second, so the cursor shows progress. */
export async function focusSession(bridge: Client, session: string) {
  document.body.style.cursor = 'progress';
  try {
    await bridge.ask(ROUTES.boardFocus, { body: { session } });
  } catch (err) {
    alert(`Couldn't bring the iTerm tab forward: ${(err as Error).message}`);
  } finally {
    document.body.style.cursor = '';
  }
}

/** `focus` brings a session's tab forward, and `switching` says so meanwhile (a button reads "Switching…"). */
export function useFocus(bridge: Client) {
  const { busy, run } = useBusy();
  const focus = (session: string) => run('focus', () => focusSession(bridge, session));
  return { switching: busy !== null, focus };
}

/** A button that brings a session's iTerm tab forward, and says "Switching…" while the bridge does it. */
export function FocusButton(props: {
  bridge: Client;
  session: string;
  class: string;
  title: string;
  children?: unknown;
}) {
  const { bridge, session } = props;
  return html`<${ActionButton} class=${props.class} attrs=${{ 'data-focus': session }} title=${props.title} busyLabel="Switching…" onClick=${() => focusSession(bridge, session)}>${props.children}</${ActionButton}>`;
}

/** A session's name as a link that brings its iTerm tab forward when the tab is known, else plain text. */
export function SessionLink(props: {
  bridge: Client;
  session: string | null;
  canFocus: boolean;
  name: string;
  title: string;
}) {
  const { bridge, session, canFocus, name, title } = props;
  return canFocus && session
    ? html`<${FocusButton} bridge=${bridge} session=${session} class="ou-board-from" title=${title}>${name}</${FocusButton}>`
    : name;
}

/** Clean up: asks first (what goes and what stays), then has the bridge remove the worktree; the bridge looks again itself. */
function CleanUp(props: { tree: BoardWorktree; api: Api }) {
  const { tree, api } = props;
  const run = async () => {
    if (!window.confirm(cleanupConfirm(tree))) {
      return;
    }
    document.body.style.cursor = 'progress';
    try {
      const done = await api.bridge.ask(ROUTES.boardWorktreeClean, {
        body: {
          path: tree.path,
          ack: [
            ...(tree.verdict === 'superseded' ? ['superseded'] : []),
            ...(tree.ignored.length ? ['ignored-files'] : []),
          ],
          ignored: tree.ignored,
        },
      });
      if (done.branch || done.note) {
        alert(
          done.branch
            ? `Removed. The branch ${done.branch.name} was deleted. To bring it back:\n${done.branch.restore}`
            : `Removed. ${done.note}`,
        );
      }
    } catch (err) {
      alert(`Not cleaned up: ${(err as Error).message}`);
    } finally {
      document.body.style.cursor = '';
      await api.refresh();
    }
  };
  return html`<${ActionButton} attrs=${{ 'data-worktree-clean': tree.path }} busyLabel="Removing…" onClick=${run} title=${tree.deletes_branch ? 'Removes the folder and deletes the merged branch' : 'Removes the folder and keeps the branch'}>Clean up</${ActionButton}>`;
}

/** One worktree: its name, where, the chips, why it is kept, and Clean up when the bridge offers it. */
export function Worktree(props: { tree: BoardWorktree; now: number; api: Api; lane?: boolean }) {
  const { tree, now, api, lane = false } = props;
  const chips = worktreeChips(tree, compactAge(tree.last_commit_at, now));
  const where = [lane && (tree.lane_label ?? tree.lane), tree.branch ?? 'detached HEAD']
    .filter(Boolean)
    .join(' · ');
  return html`<li class=${`ou-board-tree${tree.removable ? ' ou-board-tree-removable' : ''}`} data-worktree=${tree.path}>
    <div class="ou-board-tree-name" title=${tree.path}><code>${tree.name}</code> <span class="ou-local-muted">${where}</span></div>
    <${Chips} items=${chips} />
    ${!tree.removable && tree.keep.length > 0 && html`<div class="ou-local-muted ou-board-tree-keep">kept: ${tree.keep.join(', ')}</div>`}
    ${tree.removable && html`<div class="ou-board-actions"><${CleanUp} tree=${tree} api=${api} /></div>`}
  </li>`;
}

/** The chip a card with a branch that moved outside every run wears (`card.outside`). */
export const OUTSIDE_CHIP = { text: 'changed outside a run', mark: 'warn' as const };

/** The chip a card whose critic's findings are still open wears (`card.findings`): `left` on purpose for the reader, `lapsed` never handled. */
export const FINDINGS_CHIPS = {
  left: { text: 'left for you', mark: 'plain' as const },
  lapsed: { text: 'findings unhandled', mark: 'warn' as const },
};

/** Record as fix: the tip no run accounts for becomes a done fixer run on the card (the bridge reads the tip from the card, not from here). */
export function RecordFix(props: { card: BoardCard; api: Api }) {
  const { card, api } = props;
  const record = async () => {
    try {
      await api.bridge.ask(ROUTES.boardRecordFix, { body: { card: card.id } });
    } catch (err) {
      alert(`Couldn't record the fix: ${(err as Error).message}`);
    }
    await api.refresh();
  };
  return html`<${ActionButton} class="ou-board-open" attrs=${{ 'data-record-fix': card.id }} onClick=${record} title="The branch moved with no run behind it: record its tip as a fixer run on this card">Record as fix</${ActionButton}>`;
}

/** A card's worktrees, under its own chips. */
export function CardTrees(props: { card: BoardCard; now: number; api: Api }) {
  const { card, now, api } = props;
  return card.worktrees?.length
    ? html`<ul class="ou-board-trees">${card.worktrees.map((tree) => html`<${Worktree} key=${tree.path} tree=${tree} now=${now} api=${api} />`)}</ul>`
    : null;
}

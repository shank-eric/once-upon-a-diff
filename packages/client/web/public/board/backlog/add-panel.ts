import { html, useEffect, useRef, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import { sameLaneKey } from '/assets/terms/lane-key.ts';
import { MenuButton } from '/assets/ui-kit/components/menu.ts';
import type { BoardData } from '/assets/types.ts';
import type { Api } from '/assets/board/shared.ts';
import { useBusy } from '/assets/ui-kit/components/action-button.ts';
import { BACKLOG_NOTE_MAX, repoName } from '/assets/terms/text.ts';

function repoChoices(board: BoardData, repo: string) {
  const spelled = new Map<string, string>();
  for (const one of board.lanes.flatMap((lane) => lane.cards).map((card) => card.repo)) {
    if (one && !spelled.has(one.toLowerCase())) {
      spelled.set(one.toLowerCase(), one);
    }
  }
  const repos = [...spelled.values()].sort();
  return [
    { value: '', label: 'No repo', detail: 'in the General lane', checked: !repo },
    ...repos.map((one) => ({
      value: one,
      label: repoName(one),
      detail: one,
      checked: sameLaneKey(one, repo),
    })),
  ];
}

/**
 * The + Add button (for the Backlog column's heading) and the Add panel (a title, the repo the item is for and a note), which
 * is closed until asked for, and closes after an add or Escape. The repo stays between adds. What is typed stays through
 * every redraw, since Preact keeps the inputs.
 */
export function useAddPanel(api: Api) {
  const [open, setOpen] = useState(false);
  const [repo, setRepo] = useState('');
  /** An add is in flight (its refresh too): a second submit waits for it. */
  const { busy: adding, run } = useBusy();
  /** The panel was just opened: its title takes the focus once, when it first appears (not again when the board comes back after an error). */
  const justOpened = useRef(false);
  const focusIt = (element: HTMLElement | null) => {
    if (element && justOpened.current) {
      justOpened.current = false;
      element.focus();
    }
  };
  const openPanel = () => {
    api.count('board.backlog.addOpen');
    justOpened.current = true;
    setOpen(true);
  };
  useEffect(() => {
    if (!open) {
      return;
    }
    // (Escape in the repo menu is the menu's: it handles the key first and marks it, so the panel stays open with its text)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const repoItems = () => repoChoices(api.board, repo);

  const submit = (event: Event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLElement;
    const input = (name: string) => form.querySelector(`[name="${name}"]`) as HTMLInputElement;
    const item = {
      title: input('title').value.trim(),
      repo: repo || undefined,
      note: input('note').value.trim() || undefined,
    };
    return run('add', async () => {
      // cleared before the request goes out, so a redraw while it is out can't bring the text back and invite a second add
      input('title').value = '';
      input('note').value = '';
      try {
        await api.bridge.ask(ROUTES.boardBacklogAdd, { body: item });
        setOpen(false);
      } catch (err) {
        const title = input('title');
        const note = input('note');
        if (title && !title.value) {
          title.value = item.title;
        }
        if (note && !note.value) {
          note.value = item.note ?? '';
        }
        alert(`Couldn't add it: ${(err as Error).message}`);
      }
      await api.refresh();
    });
  };

  const repoLabel = repo ? repoName(repo) : 'none';
  return {
    head: open
      ? null
      : html` <button type="button" data-backlog-add-open onClick=${openPanel} title="Keep something for later">+ Add</button>`,
    form: open
      ? html`<form class="ou-board-add" data-backlog-add onSubmit=${submit}>
    <input type="text" name="title" data-backlog-title placeholder="Keep something for later" maxlength="200" required aria-label="Backlog item title" ref=${focusIt} />
    <${MenuButton} class="ou-board-add-repo" data-backlog-repo items=${repoItems} onPick=${setRepo} label="Repo for the new item" title="The repo the new item is for: its card goes in that repo's lane">Repo: ${repoLabel} ▾</${MenuButton}>
    <input type="text" name="note" placeholder="Note (optional)" maxlength=${BACKLOG_NOTE_MAX} aria-label="Note" />
    <div class="ou-board-add-actions"><button type="submit" disabled=${adding !== null}>Add</button> <button type="button" data-backlog-cancel onClick=${() => setOpen(false)}>Cancel</button></div>
  </form>`
      : null,
  };
}

/** A local story card's quiet "PR text": the title and body a session handed over, asked for when opened, to read and copy. */
import { html, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import type { PrDraft } from '/assets/types.ts';
import type { Api } from '/assets/board/shared.ts';
import { Disclosure } from '/assets/ui-kit/components/disclosure.ts';
import { PrText } from '/assets/ui-kit/components/pr-text.ts';

export function CardPrText(props: { story: string; api: Api }) {
  const { story, api } = props;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PrDraft | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    setOpen(!open);
    if (open) {
      return;
    }
    try {
      setDraft((await api.bridge.ask(ROUTES.boardPrDraft, { query: { story } })).draft);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  return html`<span class=${open ? 'ou-board-pr-text ou-board-pr-text-open' : 'ou-board-pr-text'}>
    <${Disclosure} open=${open} onToggle=${toggle} class="ou-board-story-quiet" arrowClass="ou-board-pr-text-arrow" attrs=${{ 'data-pr-text-toggle': story }} title="The PR title and body a session handed over: copy them, nothing is sent">PR text</${Disclosure}>
    ${open && failed && html`<div class="ou-local-muted" data-pr-text-failed>Couldn't read the PR text. Close and reopen to try again.</div>`}
    ${open && draft === null && html`<div class="ou-local-muted" data-pr-text-none>No PR text yet (a session hands it over with once-upon pr-draft)</div>`}
    ${open && draft && html`<${PrText} title=${draft.title} body=${draft.body} />`}
  </span>`;
}

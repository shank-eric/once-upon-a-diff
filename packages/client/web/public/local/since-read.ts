/*
 * "Since you read it": offered under the top bar when the story was retold after the reader's last read (a fix round, a
 * rebase), it shows the branch's own change before and after, per file, with the commits main gained left out (the bridge's
 * since-read route). When the branch no longer replays cleanly it shows the reason and the `git range-diff` command instead.
 */
import { html, useEffect, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import { bridge, PARAMS } from '/assets/local/page.ts';
import { claimsFor, rowsFor } from '/assets/local/diff/rows.ts';
import { DiffTable } from '/assets/local/diff/table.ts';
import type { LocalFile, SinceReadView } from '/assets/types.ts';

/** The parts of the read route's answer the offer is decided from. */
export interface ReadFacts {
  since?: { since_sha?: string | null; source?: string | null } | null;
  story_head?: string | null;
}

/** The view is offered when a chapter was read at a head that is not the head the story was told at. */
export const offersSinceRead = (facts: ReadFacts | null): boolean =>
  !!facts &&
  facts.since?.source === 'read' &&
  !!facts.since.since_sha &&
  !!facts.story_head &&
  facts.since.since_sha !== facts.story_head;

const noClick = (event: Event) => event.stopPropagation(); // a line here is not a place to leave a note

function SinceFile(props: { file: LocalFile; split: boolean }) {
  const { file, split } = props;
  const rows = rowsFor({
    file,
    split,
    notes: [],
    editors: [],
    claims: claimsFor([]),
    step: null,
    opened: undefined,
  });
  return html`<section class="ou-local-file" data-path=${file.rel} aria-label=${file.rel}>
    <header class="ou-local-file-head"><code class="ou-local-path">${file.rel}</code>
      <span class="ou-local-stat"><span class="ou-local-plus">+${file.stats.added}</span> <span class="ou-local-minus">−${file.stats.removed}</span></span></header>
    <div class="ou-local-file-body" onClickCapture=${noClick}><${DiffTable} file=${file} split=${split} rows=${rows} highlights=${null} stepName=${() => ''} hideWhitespace=${false} /></div>
  </section>`;
}

function Answer(props: { view: SinceReadView; split: boolean }) {
  const { view, split } = props;
  if (!view.available) {
    return html`<p class="ou-local-muted">${view.reason}.${view.command ? html` Run <code>${view.command}</code> to compare by hand.` : ''}</p>`;
  }
  if (!view.files.length) {
    return html`<p class="ou-local-muted">The branch's own change is the same as when you read it.</p>`;
  }
  return html`${view.files.map((file) => html`<${SinceFile} key=${file.rel} file=${file} split=${split} />`)}`;
}

/** The button, and under it what changed once clicked. `version` changes when the story is read again, so the offer is asked again. */
export function SinceRead(props: { version: string | undefined; split: boolean }) {
  const [offered, setOffered] = useState(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SinceReadView | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    try {
      setError('');
      setView(await bridge.ask(ROUTES.sinceRead, { params: PARAMS }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    let live = true;
    setError('');
    if (open) {
      load(); // the story moved while the view was open: show the new answer, not a blank
    } else {
      setView(null);
    }
    bridge
      .ask(ROUTES.readRead, { params: PARAMS })
      .then((facts) => live && setOffered(offersSinceRead(facts as ReadFacts)))
      .catch(() => live && setOffered(false));
    return () => {
      live = false;
    };
  }, [props.version]);
  if (!offered) {
    return null;
  }
  const toggle = async () => {
    setOpen(!open);
    if (!open && !view) {
      await load();
    }
  };
  return html`<div class="ou-local-since-read">
    <button type="button" class="ou-local-since-read-toggle" aria-expanded=${String(open)} onClick=${toggle}>Since you read it</button>
    ${open && error ? html`<p class="ou-local-error">${error}</p>` : null}
    ${open && view ? html`<${Answer} view=${view} split=${props.split} />` : null}
  </div>`;
}

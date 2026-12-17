// Its own element in its own shadow root: never touches GitHub's page and posts nothing.
import { Fragment, html, render, useLayoutEffect, useRef } from '/assets/preact.mjs';
import { wireStartListening, type ListenPort } from '@once-upon-a-diff/ui-kit/listen';
import { mountShadow } from '@once-upon-a-diff/ui-kit/dom';
import { bridge } from '../bridge.ts';
import { TOKENS_CSS_URL } from './tokens-css.ts';
import { createListenOption } from '../listen.ts';
import { noticeRowTitle } from '../tag-model.ts';
import type { MissingListener } from '../tag-model.ts';

const HOST_ID = 'once-upon-listen-notice';
const MAX = 3;
const NOTICE_CSS_URL = chrome.runtime.getURL('content/components/listen-notice.css');

/** wireStartListening owns the button's and the note's contents, so they stay put while the notice draws again. */
function NoticeRow(props: {
  row: MissingListener;
  index: number;
  listen: ListenPort;
  onStarted?: () => void;
}) {
  const { row, index, listen } = props;
  const button = useRef<HTMLButtonElement | null>(null);
  const note = useRef<HTMLDivElement | null>(null);
  // wired once per button: wireStartListening keeps the button's resting label from the live DOM, so wiring it again mid-click
  // would save "Looking…" as that label. What changes between draws is read when a click needs it, through these.
  const where = useRef({ repo: row.repo, checkout: row.checkout });
  where.current.checkout = row.checkout;
  const started = useRef(props.onStarted);
  started.current = props.onStarted;
  useLayoutEffect(() => {
    wireStartListening({
      button: button.current as HTMLButtonElement,
      note: note.current as HTMLDivElement,
      target: { scope: 'repo', repo: row.repo },
      listen: {
        ...listen,
        start: async (id, target) => {
          await listen.start(id, target);
          started.current?.();
        },
      },
      where: where.current,
    });
  }, []);
  const checkout = row.checkout && html` <span class="muted">· ${row.checkout}</span>`;
  const line = html`<div class="row"><span>No session listening for <b>${row.repo}</b>${checkout}</span><button data-i=${index} ref=${button} title=${noticeRowTitle(row)}>Start listening</button></div>`;
  return html`${line}<div class="note" data-n=${index} ref=${note} role="status" hidden></div>`;
}

/** The notice's lines (the first MAX repos, then "and N more repos") and its hide button. */
function Notice(props: { missing: MissingListener[]; listen: ListenPort; onStarted?: () => void }) {
  const { missing, listen, onStarted } = props;
  const rows = missing
    .slice(0, MAX)
    .map(
      (row, index) =>
        html`<${Fragment} key=${row.repo}><${NoticeRow} row=${row} index=${index} listen=${listen} onStarted=${onStarted} /></${Fragment}>`,
    );
  const more =
    missing.length > MAX &&
    html`<div class="muted">${`and ${missing.length - MAX} more repos`}</div>`;
  return html`<div class="row top"><div class="lines">${rows}${more}</div><button class="x" title="Hide until the page reloads" aria-label="Hide">×</button></div>`;
}

/** onStarted: a listen line was typed (the page looks again soon, so the row goes when the listener shows). */
export function listenNotice({ onStarted }: { onStarted?: () => void } = {}) {
  const listen = createListenOption(bridge.call);
  let host: HTMLDivElement | null = null;
  let root: HTMLDivElement | null = null;
  let dismissed = false;
  function remove() {
    if (root) {
      render(null, root); // so the rows' effects and the vnodes go with it
    }
    if (host) {
      host.remove();
    }
    host = null;
    root = null;
  }
  /** missing: from tag-model.ts's missingListeners */
  function set(missing: MissingListener[]) {
    if (dismissed || !missing.length) {
      return remove();
    }
    if (!host || !document.body.contains(host)) {
      host = document.createElement('div');
      host.id = HOST_ID;
      const mounted = mountShadow({
        host,
        stylesheets: [TOKENS_CSS_URL, NOTICE_CSS_URL],
        className: 'n',
        role: 'status',
        isolateKeys: 'root',
        into: document.body,
      });
      root = mounted.root as HTMLDivElement;
      mounted.root.addEventListener('click', (event) => {
        if ((event.target as Element).closest('button.x')) {
          dismissed = true;
          remove();
        }
      });
    }
    // drawn again on every call, and only what changed is touched, so a row's note stays put
    render(
      html`<${Notice} missing=${missing} listen=${listen} onStarted=${onStarted} />`,
      root as HTMLDivElement,
    );
  }
  return { set, remove };
}

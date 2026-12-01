/*
 * The bridge's one HTML page: the local page's shell, which loads local.js
 * with the story id. It carries no token: the page's key for its story comes
 * in the link's #fragment (./page-key.ts).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { html, raw } from '@once-upon-a-diff/terms/html';

/**
 * The sheets each page links, in this order: ui-kit's tokens and parts first, then the pages' shared base, then the page's own regions
 * (each beside its TypeScript, in public/). The board's own rules are board.css; a region has a sheet of its own only for what it alone draws.
 * A rule lives in exactly one sheet, so the order among the regions' sheets does not matter; ui.css and page.css come first so a region can override them.
 */
/** The web package's assets.json: the sheets every page links (shared) and each page's own, read by package name. */
const sheetLists = JSON.parse(
  readFileSync(fileURLToPath(import.meta.resolve('@once-upon-a-diff/web/assets.json')), 'utf8'),
) as { shared: string[]; local: string[]; board: string[] };
export const LOCAL_SHEETS = [...sheetLists.shared, ...sheetLists.local];
export const BOARD_SHEETS = [...sheetLists.shared, ...sheetLists.board];
const links = (sheets: readonly string[]) =>
  raw(sheets.map((href) => `<link rel="stylesheet" href="${href}">`).join(''));

/** The pages' CSP: only the bridge's own scripts, styles and connections. */
export const pageHeaders = () => ({
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
});

export function localPage(id: string, meta: { title: string }): string {
  // the boot JSON goes in as is: with every < written <, it can't end its script element
  const boot = raw(JSON.stringify({ story: id }).replace(/</g, '\\u003c'));
  return String(html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${meta.title}</title><link rel="icon" type="image/png" href="/assets/icon.png">${links(LOCAL_SHEETS)}
<script type="application/json" id="ou-local-boot">${boot}</script>
<script type="module" src="/assets/local/local.ts"></script></head>
<body class="ou-local"><div id="ou-local-app"><p class="ou-local-muted ou-local-loading">Loading the story…</p></div></body></html>`);
}

/** The agent board's page shell (public/board.ts draws it). It carries no key either: that comes in the link's #fragment. */
export function boardPage(): string {
  return String(html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent board</title><link rel="icon" type="image/png" href="/assets/icon.png">${links(BOARD_SHEETS)}
<script type="module" src="/assets/board.ts"></script></head>
<body class="ou-local"><div id="ou-board-app"><p class="ou-local-muted ou-local-loading">Loading the board…</p></div></body></html>`);
}

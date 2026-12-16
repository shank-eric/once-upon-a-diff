import {
  BRIDGE,
  WEB,
  EXTENSION,
  PANEL,
  GITHUB_PAGE,
  BRIDGE_CLIENT,
  UI_PKG,
  CONTRACTS,
  TERMS,
  TEST_KIT,
  BROWSER,
  rule,
} from './shared.mjs';

export const clientRules = [
  // the client side
  rule(
    'browser-no-node',
    'code that ships to a browser cannot use Node built-ins',
    { path: BROWSER },
    { dependencyTypes: ['core'] },
  ),
  rule(
    'contracts-is-bottom',
    'the contracts package is the bottom of the client and server: it imports no other package of this repo but the terms package',
    { path: CONTRACTS },
    {
      path: `${BRIDGE}|${WEB}|${EXTENSION}|${PANEL}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${UI_PKG}|${TEST_KIT}`,
    },
  ),
  rule(
    'contracts-names-itself-by-path',
    'the contracts package names its own files by relative path: by name it imports valibot and the terms package only',
    { path: CONTRACTS },
    { path: CONTRACTS, dependencyTypesNot: ['local'] },
  ),
  rule(
    'contracts-imports-only-valibot',
    'the contracts package imports nothing but itself, the terms package and valibot (an npm package or an unresolved import is refused)',
    { path: CONTRACTS },
    {
      dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-no-pkg', 'npm-unknown'],
      pathNot: 'node_modules/valibot/',
    },
  ),
  rule(
    'contracts-no-unresolved',
    'the contracts package imports nothing but itself, the terms package and valibot: an import that resolves to nothing is refused',
    { path: CONTRACTS },
    { couldNotResolve: true },
  ),
  rule(
    'terms-imports-nothing',
    'the terms package is pure rules: it imports nothing, not another package of this repo, not npm, not even one of its own files by name',
    { path: TERMS },
    {},
  ),
  rule(
    'bridge-client-below-panel-and-pages',
    'the bridge-client imports the contracts package, the terms package and ui-kit’s vendored Preact (by its URL, in use-poll.ts) and nothing else of this repo',
    { path: BRIDGE_CLIENT },
    {
      path: `${BRIDGE}|${WEB}|${EXTENSION}|${PANEL}|${GITHUB_PAGE}|${UI_PKG}|${TEST_KIT}`,
      pathNot: '^packages/client-libs/ui-kit/vendor/preact\\.mjs$',
    },
  ),
  rule(
    'ui-kit-below-panel-and-pages',
    'ui-kit sits below the panel, the pages and the extension: it imports the contracts package, the terms package and the vendored Preact, never an app, the server, the panel, a host adapter or the bridge-client',
    { path: UI_PKG },
    {
      path: `${BRIDGE}|${WEB}|${EXTENSION}|${PANEL}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${TEST_KIT}`,
    },
  ),
  rule(
    'ui-kit-imports-only-the-contracts',
    'ui-kit imports nothing from npm (the vendored Preact resolves through the tsconfig paths, and no npm package is its own): an npm package or an unresolved import is refused',
    { path: UI_PKG },
    {
      dependencyTypes: ['npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-no-pkg', 'npm-unknown'],
    },
  ),
  rule(
    'ui-kit-no-unresolved',
    'an import in ui-kit that resolves to nothing is refused',
    { path: UI_PKG },
    { couldNotResolve: true },
  ),
  rule(
    'poll-hook-is-the-pages',
    'use-poll.ts is the pages’ Preact hook: the panel, the extension and the host adapter use poll.ts',
    { path: `${PANEL}|${EXTENSION}|${GITHUB_PAGE}` },
    { path: '^packages/client-libs/bridge-client/src/use-poll\\.ts$' },
  ),
  rule(
    'panel-is-host-agnostic',
    'the panel is handed a host adapter (panel/src/host/host.ts), it never imports one (github-page is the one), or an app, or the server',
    { path: PANEL },
    {
      path: `${GITHUB_PAGE}|${WEB}|${EXTENSION}|${BRIDGE}|${TEST_KIT}`,
    },
  ),
  rule(
    'github-page-implements-the-panel-port',
    'github-page, the host adapter, implements the panel’s port (host.ts, diff-types.ts): not the composition root or a region',
    { path: GITHUB_PAGE },
    {
      path: PANEL,
      pathNot: '^packages/client/panel/src/host/(host|diff-types)\\.ts$',
    },
  ),
  rule(
    'github-page-below-apps',
    'github-page, the host adapter, sits below the apps and the server',
    { path: GITHUB_PAGE },
    { path: `${WEB}|${EXTENSION}|${BRIDGE}|${TEST_KIT}` },
  ),
  rule(
    'schemas-are-server-side',
    "the schema files (schemas.ts, schema-kit.ts, each area's schemas.ts and the valibot files split out of files/schemas.ts) import valibot, which no page or extension loads: only the server and the contracts package itself import them",
    { path: `${WEB}|${EXTENSION}|${PANEL}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${UI_PKG}` },
    {
      path: '^packages/domain/contracts/src/(schemas|schema-kit|[a-z-]+/schemas|files/(request-schemas|schema-helpers|strict|strict-inbox|strict-kit|strict-requests))\\.ts$',
    },
  ),
  rule(
    'pages-are-an-app',
    'the pages are an app: nothing imports them, and they do not import the extension or the server',
    // the panel, ui-kit, the bridge-client and the extension have their own rules over WEB (they may name the vendored Preact, by its URL only)
    { path: `${GITHUB_PAGE}|${CONTRACTS}|${BRIDGE}|${TEST_KIT}` },
    { path: WEB },
  ),
  rule(
    'preact-by-its-url-only',
    'the vendored Preact is named /assets/preact.mjs by the panel, ui-kit, github-page, the bridge-client hook and the extension’s components, so a page has one Preact: not by a relative path or a package name',
    { path: `${PANEL}|${UI_PKG}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${EXTENSION}` },
    {
      path: '^packages/client-libs/ui-kit/vendor/preact\\.mjs$',
      dependencyTypesNot: ['aliased-tsconfig-paths'],
    },
  ),
  rule(
    'pages-not-the-extension',
    'the pages and the extension are separate apps',
    { path: WEB },
    { path: `${EXTENSION}|${BRIDGE}` },
  ),
  rule(
    'extension-is-an-app',
    'the extension is an app: nothing imports it, and it does not import the server or the pages',
    { pathNot: EXTENSION },
    { path: EXTENSION },
  ),
  rule(
    'extension-not-the-server',
    'the extension meets the server over HTTP, not by import',
    { path: EXTENSION },
    { path: `${BRIDGE}|${WEB}` },
  ),
  // the /assets/ spelling: the browser imports by URL, the extension's bundle and the packages by name
  rule(
    'client-names-packages-not-page-urls',
    'the panel, ui-kit and the bridge-client hook are shared by the extension and the pages: the one page URL they name is the vendored Preact (/assets/preact.mjs), and they import packages, never a page module',
    { path: `${PANEL}|${UI_PKG}|^packages/client-libs/bridge-client/src/use-poll\\.ts$` },
    {
      dependencyTypes: ['aliased-tsconfig-paths'],
      pathNot: '^packages/client-libs/ui-kit/vendor/preact\\.mjs$',
    },
  ),
  rule(
    'no-page-urls-at-all',
    'github-page is served at /assets/ for the pages, and the bridge-client’s client.ts and poll.ts are shared with the panel and the extension: they name packages, not an /assets/ URL (use-poll.ts, the pages’ hook, may name the vendored Preact)',
    { path: `${GITHUB_PAGE}|^packages/client-libs/bridge-client/src/(?!use-poll\\.ts$)` },
    { dependencyTypes: ['aliased-tsconfig-paths'] },
  ),
  rule(
    'contracts-names-no-page-urls',
    'the contracts package names its own files by relative path, not by an /assets/ URL',
    { path: CONTRACTS },
    { dependencyTypes: ['aliased-tsconfig-paths'] },
  ),
  rule(
    'no-unresolved',
    'an import that resolves to nothing (a mistyped path, an /assets/ URL no tsconfig path maps, a package path its exports do not expose) is refused',
    {},
    { couldNotResolve: true },
  ),
];

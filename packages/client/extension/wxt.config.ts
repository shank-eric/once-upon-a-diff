/*
 * The extension's build: WXT (Vite) bundles src/entrypoints into
 * .output/chrome-mv3, the folder Chrome loads unpacked. `yarn dev` rebuilds it
 * on every change and reloads the extension, `yarn build` builds it once, and
 * `yarn zip` builds the store copy (no `key`) into .output/store.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'wxt';

/**
 * The public half of the extension's signing key (the private half is kept out of git). It fixes the extension's
 * ID at faaibhigocihefldbmdgchcnnclalkmo wherever the folder is loaded from, so chrome.storage (the bridge port and
 * token) survives a reload or a move.
 */
const KEY =
  // eslint-disable-next-line max-len -- one base64 string
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxrQdR/Nz2MWrHd3jU4mZp5hyrm/WU1nW4OPuumezJ5RM6OPfwGfriZsHnvTf3NCOWlfKcqMtZA+uG1rXkfDTPEPejyHbjztvvqtXsbYDStUy5T/GePu82QZOPh9HchI4mGCohf+0p09i899a5B/HSzBneWrC4h0tXILvYhh9K8NDAO2ndur4yYL8eUJWbk/M3E8/TUR5m8N6ljrZd2Q+iYhylCn1zwNq3oO/LQUdYSBor8W8wftzzgknE/jo8UcOFriol6uAVDdwk06yr9z8Vzm1c+DkUb0cvmutppIDZje+fCbjFuPVL9T9YelceXBzuZRalOVzqD05tFHQ/QX4tQIDAQAB';
/** The Chrome Web Store signs with its own key and refuses a manifest that has one. */
const STORE = !!process.env.ONCE_UPON_STORE;

const require = createRequire(import.meta.url);

/**
 * Stylesheets the content scripts link into their shadow roots (and the page's head), copied as is to the same
 * paths in the output (a `@once-upon-a-diff/...` source is another package's, reached by name): they're web-accessible, so github.com can load them from the extension.
 */
const LINKED_CSS = {
  'panel/page.css': '@once-upon-a-diff/panel/css/page.css',
  'panel/panel.css': '@once-upon-a-diff/panel/css/panel.css',
  'panel/ask/ask.css': '@once-upon-a-diff/panel/ask/ask.css',
  'panel/drafts/drafts.css': '@once-upon-a-diff/panel/drafts/drafts.css',
  'panel/fixes/fixes.css': '@once-upon-a-diff/panel/fixes/fixes.css',
  'panel/rebuild/rebuild.css': '@once-upon-a-diff/panel/rebuild/rebuild.css',
  'panel/reading/reading.css': '@once-upon-a-diff/panel/reading/reading.css',
  'panel/shots/shots.css': '@once-upon-a-diff/panel/shots/shots.css',
  'ui-kit/tokens.css': '@once-upon-a-diff/ui-kit/css/tokens.css',
  'ui-kit/ui.css': '@once-upon-a-diff/ui-kit/css/ui.css',
  'content/components/story-tag.css': 'src/content/components/story-tag.css',
  'content/components/listen-notice.css': 'src/content/components/listen-notice.css',
  'content/components/toast.css': 'src/content/components/toast.css',
};

/**
 * The panel names the vendored Preact as the pages do, /assets/preact.mjs (the bridge serves it from the ui-kit package). The bundle takes
 * the same file, so the panel runs the very bytes the board does, with no second Preact to keep in step.
 */
const VENDORED_PREACT = require.resolve('@once-upon-a-diff/ui-kit/vendor/preact.mjs');

export default defineConfig({
  srcDir: 'src',
  publicDir: 'src/public',
  outDir: STORE ? '.output/store' : '.output',
  // one folder for `yarn dev` and `yarn build`, so Chrome loads the same one either way
  outDirTemplate: '{{browser}}-mv{{manifestVersion}}',
  imports: false,
  vite: () => ({ resolve: { alias: { '/assets/preact.mjs': VENDORED_PREACT } } }),
  // you load .output/chrome-mv3 in your own Chrome; `yarn dev` only rebuilds it and reloads the extension
  webExt: { disabled: true },
  dev: { server: { port: 4830 } }, // the usual 3000 is often taken
  manifest: {
    name: 'Once Upon a Diff',
    short_name: 'Once Upon',
    description:
      "Shows a code-review story (overview, then chapters) in a side panel on a GitHub pull request, with the diff filtered to each chapter's files",
    ...(STORE ? {} : { key: KEY }),
    action: { default_title: 'Show or hide the story panel' },
    permissions: ['storage'],
    host_permissions: ['http://127.0.0.1/*'],
    commands: {
      'toggle-panel': {
        suggested_key: { default: 'Alt+Shift+S' },
        description: 'Show or hide the story panel',
      },
      'open-board': {
        suggested_key: { default: 'Alt+Shift+B' },
        description: 'Open the agent board: your work to merge, with its sessions and agents',
      },
    },
    icons: { 16: 'icons/icon16.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' },
    web_accessible_resources: [
      // use_dynamic_url: reachable only by a per-session URL, so github.com can't probe the fixed ID to detect the extension
      {
        resources: Object.keys(LINKED_CSS),
        matches: ['https://github.com/*'],
        use_dynamic_url: true,
      },
    ],
  },
  hooks: {
    'build:publicAssets': (wxt, files) => {
      for (const [dest, src] of Object.entries(LINKED_CSS)) {
        files.push({
          absoluteSrc: src.startsWith('@')
            ? require.resolve(src)
            : path.resolve(wxt.config.root, src),
          relativeDest: dest,
        });
      }
    },
  },
});

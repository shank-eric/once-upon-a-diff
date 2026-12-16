/*
 * A DOM for testing the board's Preact components with no browser: the test kit's linkedom document as the globals Preact and
 * the component read, and a resolver so a page module's `/assets/...` imports (which the bridge serves) load from the files
 * they come from. Import it first, then import the component.
 */
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { installDom } from '@once-upon-a-diff/test-kit/dom';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
/** A file of a package `/assets/<name>/...` stands for, by the package's name: its exports map `./*` to the file under src/. */
const inPackage = (name: string, file: string) =>
  import.meta.resolve(`@once-upon-a-diff/${name}/${file.replace(/\.ts$/, '')}`);

const PACKAGE_ASSETS: [string, RegExp][] = [
  ['panel', /^\/assets\/panel\/([a-z0-9/-]+\.ts)$/],
  ['ui-kit', /^\/assets\/ui-kit\/([a-z0-9/-]+\.ts)$/],
  ['github-page', /^\/assets\/github-page\/([a-z0-9-]+\.ts)$/],
  ['bridge-client', /^\/assets\/bridge-client\/([a-z0-9-]+\.ts)$/],
  ['contracts', /^\/assets\/contracts\/([a-z0-9/-]+\.ts)$/],
  ['terms', /^\/assets\/terms\/([a-z0-9-]+\.ts)$/],
];
const PAGE_ASSETS: [string, RegExp][] = [
  ['board', /^\/assets\/board\/([a-z0-9/-]+\.ts)$/],
  ['local', /^\/assets\/local\/([a-z0-9/-]+\.ts)$/],
];

function assetUrl(specifier: string): string | undefined {
  if (specifier === '/assets/preact.mjs') {
    return import.meta.resolve('@once-upon-a-diff/ui-kit/vendor/preact.mjs');
  }
  for (const [name, pattern] of PACKAGE_ASSETS) {
    const match = pattern.exec(specifier);
    if (match) {
      return inPackage(name, match[1]);
    }
  }
  for (const [folder, pattern] of PAGE_ASSETS) {
    const match = pattern.exec(specifier);
    if (match) {
      return pathToFileURL(path.join(PUBLIC, folder, match[1])).href;
    }
  }
  const asset = /^\/assets\/([a-z0-9-]+\.ts)$/.exec(specifier);
  return asset ? pathToFileURL(path.join(PUBLIC, asset[1])).href : undefined;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = assetUrl(specifier);
    return url ? { url, shortCircuit: true } : nextResolve(specifier, context);
  },
});

export const { window, document, root, saved, tick, fire } = installDom({
  html: '<!doctype html><html><body><div id="ou-board-app"></div></body></html>',
  rootId: 'ou-board-app',
  // linkedom has no layout: the panel is as wide as its --ou-voice-width says, else 340
  // and a list's items are 100 tall, one under the other
  rect: (element, board) => ({
    width: Number.parseInt(board.style.getPropertyValue('--ou-voice-width')) || 340,
    top: element.parentElement ? [...element.parentElement.children].indexOf(element) * 100 : 0,
    height: 100,
  }),
});

/*
 * The frame's elements: the host element and its shadow root with the stylesheets' links, and the aside the panel is drawn in.
 */
import { stylesheetLink } from '@once-upon-a-diff/ui-kit/dom';
import type { PanelContext } from '../../host/context.ts';

export function createElements(context: PanelContext) {
  const { hostId, panelId, opts } = context;
  // tokens.css (the --ou-* theme tokens) and page.css go in the page's head, tokens.css (a second link, a link sits in one place),
  // ui.css (the shared pieces), panel.css and then each region's sheet in the shadow root, in that order, from where the host says
  // (opts.stylesheets): the extension's copies on GitHub, the bridge's /assets/ on the local page.
  const pageTokens = stylesheetLink(opts.stylesheets.tokens);
  pageTokens.id = hostId + '-tokens';
  const pageStyle = stylesheetLink(opts.stylesheets.page);
  pageStyle.id = hostId + '-style';
  const shadowTokens = stylesheetLink(opts.stylesheets.tokens);
  const uiStyle = stylesheetLink(opts.stylesheets.ui);
  const panelStyle = stylesheetLink(opts.stylesheets.panel);
  const regionStyles = opts.stylesheets.regions.map(stylesheetLink);
  const host = document.createElement('div');
  host.id = hostId;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(shadowTokens, uiStyle, panelStyle, ...regionStyles);
  const root = document.createElement('aside');
  root.id = panelId;
  // focusable, so a click anywhere in the panel moves focus off the page and the page's single-key shortcuts (GitHub's, Refined GitHub's j/k/x) don't fire while you read
  root.tabIndex = -1;
  root.setAttribute('aria-label', 'Once Upon a Diff');
  /** The panel's element for selector, or null. The frame's own (.ou-title, .ou-body...) are always there. */
  const $ = <T extends HTMLElement = HTMLElement>(selector: string): T | null =>
    root.querySelector<T>(selector);

  return {
    host,
    shadow,
    root,
    $,
    pageTokens,
    pageStyle,
    shadowTokens,
    uiStyle,
    panelStyle,
    regionStyles,
  };
}

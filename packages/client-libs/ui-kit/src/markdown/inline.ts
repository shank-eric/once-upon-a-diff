import { Html, escapeHtml, html, raw, unescapeHtml } from '@once-upon-a-diff/terms/html';

/** `url` and `text` are escaped markup already and the answer goes into the page raw; null leaves the link to the safe-href rule. */
export type MarkdownLink = (url: string, text: string) => string | null;

// eslint-disable-next-line no-control-regex -- the placeholder markers are control characters on purpose
const CODE_MARK = /\u0000(\d+)\u0000/g;
/** No quote, angle bracket, space or placeholder marker, so a link can't leave its attribute. */
// eslint-disable-next-line no-control-regex -- the placeholder markers are control characters on purpose
const SAFE_HREF = /^(?:https?:\/\/|\/(?!\/)|\.{1,2}\/|#)[^\s"'<>`\u0000-\u0002]*$/;
// eslint-disable-next-line no-control-regex -- the placeholder markers are control characters on purpose
const MARKERS = /[\u0000\u0001\u0002]/;
// eslint-disable-next-line no-control-regex -- the placeholder markers are control characters on purpose
const LINK_MARK = /\u0002(\d+)\u0002/g;

/** The link's markup, or null when its URL isn't one SAFE_HREF allows. `text` is markup already. */
function linkHtml(text: string, escapedUrl: string): string | null {
  if (MARKERS.test(escapedUrl)) {
    return null;
  }
  const href = unescapeHtml(escapedUrl);
  if (!SAFE_HREF.test(href)) {
    return null;
  }
  return String(html`<a href="${href}" target="_blank" rel="noopener noreferrer">${raw(text)}</a>`);
}

/** Bold and italics, on text that's escaped already. */
const emphasis = (text: string): string =>
  text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>');

export function inlineHtml(source: string, hostLink: MarkdownLink | undefined): Html {
  const codes: string[] = [];
  let html = escapeHtml(source).replace(
    /`([^`]+)`/g,
    (match, code: string) => `\u0000${codes.push(code) - 1}\u0000`,
  );
  // links first, each kept aside whole, so the emphasis pass can't reach into a URL
  const links: string[] = [];
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, text: string, url: string) => {
    // a link the host owns (a jump to a file of the PR), else a safe web link
    const markup = hostLink?.(url, emphasis(text)) ?? linkHtml(emphasis(text), url);
    return markup === null ? match : `\u0002${links.push(markup) - 1}\u0002`;
  });
  html = emphasis(html).replace(LINK_MARK, (match, indexText: string) => links[Number(indexText)]);
  html = html.replace(CODE_MARK, (match, indexText: string) => {
    const index = Number(indexText);
    return `<code>${codes[index]}</code>`;
  });
  return raw(html);
}

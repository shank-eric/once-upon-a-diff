/** Keeps key events inside our element, so the host page's single-key shortcuts don't fire while typing in it. */
export function stopKeyEvents(target: EventTarget): void {
  for (const type of ['keydown', 'keypress', 'keyup']) {
    target.addEventListener(type, (event) => event.stopPropagation());
  }
}

/** How long an element waits, hidden, for its stylesheets before it shows anyway. */
const STYLESHEET_WAIT_MS = 1500;

/** A <link rel="stylesheet"> for href, to put in a shadow root or the document's head. */
export function stylesheetLink(href: string): HTMLLinkElement {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  return link;
}

/** Call it before the links go on the page: a link starts loading when it is connected. */
export function hideUntilStyled(element: HTMLElement, links: HTMLLinkElement[]): void {
  element.style.visibility = 'hidden';
  const loads = links.map(
    (link) =>
      new Promise<unknown>((resolve) => {
        link.addEventListener('load', resolve, { once: true });
        link.addEventListener('error', resolve, { once: true });
      }),
  );
  const waited = new Promise((resolve) => setTimeout(resolve, STYLESHEET_WAIT_MS));
  Promise.race([Promise.all(loads), waited]).then(() => element.style.removeProperty('visibility'));
}

export function mountShadow(options: {
  host: HTMLElement;
  stylesheets: string[];
  className: string;
  tag?: string;
  role?: string;
  isolateKeys?: 'root' | 'shadow';
  into?: Element;
}): { host: HTMLElement; shadow: ShadowRoot; root: HTMLElement; links: HTMLLinkElement[] } {
  const { host, stylesheets, className, tag = 'div', role, isolateKeys, into } = options;
  const shadow = host.attachShadow({ mode: 'open' });
  const links = stylesheets.map(stylesheetLink);
  const root = document.createElement(tag);
  root.className = className;
  if (role) {
    root.setAttribute('role', role);
  }
  shadow.append(...links, root);
  hideUntilStyled(host, links);
  if (isolateKeys) {
    stopKeyEvents(isolateKeys === 'root' ? root : shadow);
  }
  into?.appendChild(host);
  return { host, shadow, root, links };
}

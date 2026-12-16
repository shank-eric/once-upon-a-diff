/*
 * A DOM for testing browser code with no browser: linkedom's document as the globals a component reads, with the pieces
 * linkedom lacks filled in (on<event> properties, a listener's `this`, focus, layout numbers, localStorage). Call
 * installDom once, before importing the code under test. Each test file is its own process, so one call per file; a second call throws.
 * The prototype patches themselves are in dom-patches.ts.
 */
import { parseHTML } from 'linkedom';
import {
  hideNodeLinks,
  installDialog,
  installEventProperties,
  installFocus,
  installListenerThis,
} from './dom-patches.ts';
import { assertNoLiveTimers } from './timers.ts';

export interface DomOptions {
  /** The page's HTML. */
  html: string;
  /** The id of the element the code under test renders into: `root` in the answer. */
  rootId: string;
  /** What getBoundingClientRect answers for `element` (linkedom has no layout). The default is 340 wide, and a list's items 100 tall, one under the other. */
  rect?: (element: HTMLElement, root: HTMLElement) => Partial<DOMRect>;
}

let installed = false;

/** Installs the DOM as the globals and answers with it. It patches linkedom's prototypes and the globals, so it refuses a second call in one process. */
export function installDom({ html, rootId, rect }: DomOptions) {
  if (installed) {
    throw new Error(
      'installDom was already called in this process: call it once, in the file that owns the DOM',
    );
  }
  installed = true;
  // a test file with a DOM runs pages and panels that poll and tick: one that is not torn down fails the file here
  assertNoLiveTimers();
  const { window, document } = parseHTML(html);
  const root = document.getElementById(rootId) as unknown as HTMLElement;
  installEventProperties(window);
  // linkedom has no requestSubmit: a submit event, which is what the form's listeners wait for
  (window.HTMLElement.prototype as unknown as { requestSubmit: () => void }).requestSubmit =
    function (this: HTMLElement) {
      this.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    };
  window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (rect) {
      return rect(this, root) as DOMRect;
    }
    const top = this.parentElement ? [...this.parentElement.children].indexOf(this) * 100 : 0;
    return { width: 340, top, height: 100 } as DOMRect;
  };
  hideNodeLinks(window.Node.prototype, document);
  window.HTMLElement.prototype.setPointerCapture = function () {};
  installDialog(window, document);
  installFocus(window, document);
  installListenerThis(window);

  const saved = new Map<string, string>();
  Object.assign(globalThis, {
    window,
    document,
    innerWidth: 1000,
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
    },
  });
  (window as unknown as { innerWidth: number }).innerWidth = 1000;

  /** Lets Preact's debounced re-render and any awaited calls run. */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  /** An event as a browser would send it, with the fields the handlers read. */
  const fire = (target: Element, type: string, fields: Record<string, unknown> = {}) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { button: 0, pointerId: 1, ...fields });
    target.dispatchEvent(event);
    return event;
  };
  return { window, document, root, saved, tick, fire };
}

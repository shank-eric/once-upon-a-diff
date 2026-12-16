/*
 * PR lists (a repo's /pulls, the global /pulls, and PR search results): one
 * story tag after each PR's title, and the tag is the control
 * (components/story-tag.ts): Story opens Files changed, Build story or Update asks
 * for one, Queued and Building… show progress. Whether a session is listening
 * is said once for the page, per repo, by the notice (components/listen-notice.ts).
 * One batched bridge call per page. The tags are our own elements in their
 * own shadow roots; nothing of GitHub's is clicked.
 */
import { prKey } from '@once-upon-a-diff/terms/ids';
import { conversationPr, isPullListPage } from '@once-upon-a-diff/github-page/pages';
import { extensionAlive } from '../bridge.ts';
import { createPrTags } from '../pr-tags.ts';
import type { PrRef } from '../tag-model.ts';
import type { PageRoute } from '../route.ts';

/** A PR's title link on the list, and its row. */
interface PrLink extends PrRef {
  link: HTMLAnchorElement;
  row: Element;
}

const ATTR = 'data-ou-badge';
const DEBOUNCE_MS = 300;
// the PR's title link, as classic lists, the new React lists and search results mark it
const TITLE_LINK =
  '[data-hovercard-type="pull_request"], .js-navigation-open, [data-testid*="title" i], h3 a, [id^="issue_"] a.Link--primary';

function titledPr(link: HTMLAnchorElement) {
  if (link.closest(`[${ATTR}]`)) {
    return null;
  }
  const url = new URL(link.href, location.origin);
  const pr = conversationPr(url.pathname);
  if (!pr || url.origin !== location.origin) {
    return null;
  }
  const text = (link.textContent || '').trim();
  if (!text || /^#\d+$/.test(text)) {
    return null; // "#123" references, not titles
  }
  const isTitle = link.matches(TITLE_LINK) || !!link.closest('[data-testid*="title" i], h3, h4');
  return isTitle ? pr : null;
}

/** Title links to PRs on the page, one per row: [{link, row, repo, number}] */
function prLinks(): PrLink[] {
  const out: PrLink[] = [];
  const rows = new Set<Element>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/pull/"]')) {
    const pr = titledPr(link);
    if (!pr) {
      continue;
    }
    const row =
      link.closest('.js-issue-row, [role="listitem"], li, [data-testid*="row" i], tr, article') ||
      (link.parentElement as Element);
    if (rows.has(row)) {
      continue;
    }
    rows.add(row);
    out.push({ link, row, repo: pr.repo, number: pr.number });
  }
  return out;
}

/** True when every change was inside one of our own tags. */
function allOurs(mutations: MutationRecord[]) {
  return mutations.every(
    (mutation) =>
      mutation.target.nodeType === 1 &&
      (mutation.target as Element).closest &&
      (mutation.target as Element).closest(`[${ATTR}]`),
  );
}

export function createPullListPage() {
  const tags = createPrTags({
    attr: ATTR,
    onDue: (prs, signal) => (prs.length ? scan({ only: prs, signal }) : undefined), // the poll: PRs in flight, or all while the bridge is down
  });
  let scanning = false;
  let pending: ReturnType<typeof setTimeout> | 0 = 0;

  const canScan = () => !scanning && extensionAlive() && isPullListPage(location);

  function render(item: PrLink) {
    let host = item.row.querySelector(`[${ATTR}="${prKey(item.repo, item.number)}"]`);
    if (!host) {
      host = tags.hostFor(item);
      item.link.after(host);
    }
    tags.show(host, item);
  }

  /** Tags every PR on the page, looking up the ones it doesn't know yet (force: all of them; only: just these, again). */
  async function scan({
    force = false,
    only = null as PrRef[] | null,
    signal = undefined as AbortSignal | undefined,
  } = {}) {
    if (!canScan()) {
      return;
    }
    scanning = true;
    try {
      const items = prLinks();
      const answer = await tags.look(only || items, { force: force || !!only, signal });
      if (!answer.ok) {
        return; // no bridge, no badges: the list stays as GitHub draws it
      }
      for (const item of items) {
        render(item);
      }
      tags.showNotice(items.map((item) => item.repo));
    } finally {
      scanning = false;
    }
  }

  // GitHub (and Refined GitHub) redraw list rows; put badges back after any change, debounced
  const observer = new MutationObserver((mutations) => {
    if (!allOurs(mutations) && !pending) {
      pending = setTimeout(() => {
        pending = 0;
        scan();
      }, DEBOUNCE_MS);
    }
  });

  /** Entering a list page starts watching it; leaving one stops. */
  function enterOrLeave(onList: boolean) {
    if (onList) {
      observer.observe(document.body, { childList: true, subtree: true });
      scan();
    } else {
      observer.disconnect();
      tags.clear(); // its notice, and the poll's targets: nothing on the list is watched once you leave it
    }
  }

  /** Every navigation and coming back to the tab, from the router (the tags' poll looks again on its own). */
  function route({ kind, navigated, reason }: PageRoute) {
    if (navigated) {
      enterOrLeave(kind === 'list');
    } else if (kind === 'list' && reason === 'back') {
      scan({ force: true }); // back on the tab: another tab or a session may have moved things on
    }
  }

  function start() {
    enterOrLeave(isPullListPage(location));
  }

  return { route, start };
}

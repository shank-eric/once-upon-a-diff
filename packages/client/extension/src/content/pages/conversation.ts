/*
 * A PR's Conversation tab (/owner/repo/pull/N): the same single story tag as
 * PR lists (pr-tags.ts), next to the PR's title, and the page-level
 * notice when no session is listening for the repo. It comes back after
 * GitHub redraws the header or navigates in the page, looks again while a
 * story is queued or building (the tags' poll), and only reads from GitHub's page.
 */
import { prKey } from '@once-upon-a-diff/terms/ids';
import { conversationPr, pageKindOf } from '@once-upon-a-diff/github-page/pages';
import { extensionAlive } from '../bridge.ts';
import { createPrTags, titleElement } from '../pr-tags.ts';
import type { PrRef } from '../tag-model.ts';
import type { PageRoute } from '../route.ts';

const ATTR = 'data-ou-convo';
type PrTags = ReturnType<typeof createPrTags>;

/** Our tag's host after the title, made (again) when it's missing or is for another PR. */
function tagHostOnPage(tags: PrTags, pr: PrRef & { key: string }) {
  let host = document.querySelector(`[${ATTR}]`);
  if (host && host.getAttribute(ATTR) !== pr.key) {
    host.remove();
    host = null;
  }
  if (host) {
    return host;
  }
  const title = titleElement();
  if (!title) {
    return null;
  }
  host = tags.hostFor(pr);
  title.after(host);
  return host;
}

export function createConversationPage() {
  const tags = createPrTags({
    attr: ATTR,
    onDue: (_prs, signal) => look(signal), // the poll: the page's PR is in flight, or the bridge is down
    scope: () => (pr ? [pr] : []),
  });
  let pr: (PrRef & { key: string }) | null = null;
  let busy = false;

  function render() {
    if (!pr || !tags.resultOf(pr)) {
      return;
    }
    const host = tagHostOnPage(tags, pr);
    if (host) {
      tags.show(host, pr);
    }
    tags.showNotice([pr.repo]);
  }

  async function look(signal?: AbortSignal) {
    if (busy || !pr) {
      return;
    }
    busy = true;
    const mine = pr;
    try {
      const answer = await tags.look([pr], { force: true, signal });
      if (pr === mine && answer.ok) {
        render(); // no bridge, no tag: the page stays as GitHub draws it
      }
    } finally {
      busy = false;
    }
  }

  function forgetPr() {
    if (pr) {
      pr = null;
      tags.clear();
      document.querySelector(`[${ATTR}]`)?.remove();
    }
  }

  const isOtherPr = (shown: string, key: string | null, reason: PageRoute['reason'] | undefined) =>
    shown !== key || reason === 'back';

  /** Every tick and navigation, from the router: follow the PR on screen. */
  function route({ kind, reason }: Pick<PageRoute, 'kind'> & Partial<PageRoute>) {
    const now = kind === 'conversation' ? conversationPr(location.pathname) : null;
    const key = now ? prKey(now.repo, now.number) : null;
    if (!now) {
      forgetPr();
      return;
    }
    if (!pr || isOtherPr(pr.key, key, reason)) {
      pr = { ...now, key: key as string }; // there's a key with a PR
      look();
      return;
    }
    // GitHub redraws the header: put the tag back
    if (tags.resultOf(pr) && !document.querySelector(`[${ATTR}="${CSS.escape(key as string)}"]`)) {
      render();
    }
  }

  function start() {
    if (extensionAlive()) {
      route({ kind: pageKindOf(location) });
    }
  }

  return { route, start };
}

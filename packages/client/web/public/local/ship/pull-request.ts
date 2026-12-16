/*
 * Create pull request, in the page's header. The button opens a confirm box that says where the branch stands on
 * GitHub (GET .../pr) and what a push would send, with the title and body a session handed over (`once-upon
 * pr-draft`) to check and edit. Its own button pushes the branch when it needs it (POST .../pr, never forced),
 * then opens GitHub's compare page with the title and body filled in, where the reviewer makes the PR. Once the
 * branch has an open PR, the header's button is a link to it, with how many commits the local branch is ahead of GitHub's
 * and a Push for them (push-ahead.ts), or, when history was rewritten, a chip and a force-push line to copy.
 */
import { html as vdom, useState } from '/assets/preact.mjs';
import { plural } from '/assets/terms/text.ts';
import { forceLeaseLine } from '/assets/terms/git-lines.ts';
import { CopyButton } from '/assets/ui-kit/components/copy-button.ts';
import { Disclosure } from '/assets/ui-kit/components/disclosure.ts';
import { PrText } from '/assets/ui-kit/components/pr-text.ts';
import type { ActionSpec } from './action-dialog.ts';
import {
  blockerOf,
  compareUrl,
  done,
  fieldOf,
  fields,
  lead,
  standing,
} from './pull-request-box.ts';
import { ROUTES } from '/assets/contracts/routes.ts';
import { bridge, PARAMS } from '/assets/local/page.ts';
import { openDialog, takeView } from '/assets/local/actions.ts';
import { store, storyOf, type ShipState } from '/assets/local/store.ts';
import type { LocalStoryData } from '/assets/local/page.ts';
import type { PrView } from '/assets/types.ts';

/** How often coming back to the tab may look again for the PR (ls-remote and gh each time). */
const RECHECK_MS = 30000;

let lastLook = 0;

/** How many commits the local branch has that GitHub's copy lacks, when the view says it is a plain fast-forward behind. */
function aheadCount(view: PrView) {
  return view.remote.state === 'ahead' ? view.to_push.length : 0;
}

/** The branch has an open PR and commits GitHub's copy lacks (ahead, or rewritten): something is left to push. */
function isPushable(view: PrView) {
  return view.remote.state === 'ahead' || view.remote.state === 'diverged';
}

/** The branch has an open PR and nothing left to push: Approve goes, the PR is the next step. */
export function isPullDone(view: PrView | null) {
  return !!view && !!view.pull && !isPushable(view);
}

/** The force-with-lease line for a rewritten branch, or null when the view lacks what it needs (copy only: nothing runs it). */
function forceLineOf(view: PrView) {
  if (view.remote.state !== 'diverged' || !view.branch || !view.head_sha || !view.remote.sha) {
    return null;
  }
  return forceLeaseLine({
    branch: view.branch,
    expectedSha: view.remote.sha,
    headSha: view.head_sha,
  });
}

/** Push (a fast-forward) or, for rewritten history, a chip and the line to copy and run by hand. */
function pushParts(view: PrView) {
  if (view.remote.state === 'ahead') {
    return vdom`<span class="ou-local-ahead">${plural(aheadCount(view), 'commit')} ahead</span><button type="button" class="ou-local-push-ahead" title="Push the commits GitHub's copy of this branch lacks (a fast-forward, never forced)" onClick=${() => openDialog('push')}>Push</button>`;
  }
  const line = forceLineOf(view);
  const copy =
    line &&
    vdom`<${CopyButton} text=${line} onFailed=${() => "Couldn't copy"} attrs=${{ 'data-force-line': true }}>Copy force-push line</${CopyButton}>`;
  return vdom`<span class="ou-local-ahead ou-local-rewritten" title="GitHub's copy has commits this checkout doesn't, or this branch was rewritten. The app never force-pushes: run the copied line yourself in this branch's checkout, after looking at git fetch and the remote's commits.">rewritten, needs force-push</span>${copy}`;
}

/** The PR title and body a session handed over, to read and copy whatever the PR's state (a popover under a quiet "PR text"). */
function PrTextControl(props: { draft: { title: string; body: string } }) {
  const [open, setOpen] = useState(false);
  return vdom`<span class="ou-local-pr-text">
    <${Disclosure} open=${open} onToggle=${() => {
      setOpen(!open);
      if (!open) {
        void lookForPull(true);
      }
    }} class="ou-local-pr-text-toggle" arrowClass="ou-local-pr-text-arrow" attrs=${{ 'data-pr-text-toggle': true }} title="The PR title and body a session handed over: copy them, nothing is sent">PR text</${Disclosure}>
    ${open && vdom`<div class="ou-local-pr-text-pop"><${PrText} title=${props.draft.title} body=${props.draft.body} /></div>`}
  </span>`;
}

/** The header's PR controls: the button or link, and the PR text when a session handed it over. */
export function PrButtons(props: { story: LocalStoryData; ship: ShipState }) {
  const draft = props.ship.prView?.draft;
  return vdom`${PrButton(props)}${draft && vdom`<${PrTextControl} draft=${draft} />`}`;
}

/** The header's button: a link to the open PR once there is one, else Create pull request (on a branch other than its base). */
function PrButton(props: { story: LocalStoryData; ship: ShipState }) {
  const { story, ship } = props;
  const view = ship.prView;
  // a PR from the base branch into itself makes no sense, and its push would send the whole default branch
  if (
    !story.local.branch ||
    story.local.branch === story.local.base ||
    (view && view.branch === view.base)
  ) {
    return null;
  }
  const pull = view && view.pull;
  if (pull) {
    const link = vdom`<a class="ou-local-pr-link" href=${pull.url} target="_blank" rel="noopener">Open PR #${String(pull.number)}</a>`;
    if (!view || !isPushable(view)) {
      return link;
    }
    return vdom`${pushParts(view)}${link}`;
  }
  return vdom`<button type="button" class="ou-local-pr" title="Push this branch if it needs it, then open GitHub's Create pull request page" onClick=${() => openDialog('pr')}>Create pull request</button>`;
}

/** Looks where the branch stands (quietly: the header button only), at most every RECHECK_MS unless forced. */
export async function lookForPull(force = false) {
  const { local } = storyOf();
  // a page opened with the read-only key may look (GET), so its Open PR link shows; only pushing is refused
  if (!local.branch || (!force && Date.now() - lastLook < RECHECK_MS)) {
    return;
  }
  const hadPull = store.get().ship.prView?.pull ?? null;
  lastLook = Date.now();
  try {
    const view: PrView = await bridge.ask(ROUTES.prView, { params: PARAMS });
    if (hadPull && !view.pull) {
      view.pull = hadPull; // gh not answering for a moment doesn't close a PR already seen
    }
    takeView(view);
  } catch {
    /* the bridge may be restarting; the button still works */
  }
}

async function create(view: PrView, form: HTMLFormElement) {
  const base = fieldOf(form, 'base').trim() || view.base;
  const title = fieldOf(form, 'title').trim();
  const body = fieldOf(form, 'body').trim();
  const { url, bodyLeftOut } = compareUrl({
    repo: view.repo as string,
    base,
    branch: view.branch as string,
    title,
    body,
  });
  // opened now, on the click, so the browser doesn't block it once the push is done
  const tab = window.open('about:blank', '_blank');
  if (tab) {
    tab.opener = null;
  }
  let output = '';
  try {
    if (view.remote.state !== 'same') {
      const answer = await bridge.ask(ROUTES.prPush, {
        params: PARAMS,
        body: { action: 'push', head_sha: view.head_sha },
      });
      output = answer.output;
      takeView(answer.view);
    }
  } catch (err) {
    if (tab) {
      tab.close();
    }
    throw err;
  }
  if (tab) {
    tab.location.href = url;
  }
  lastLook = 0; // look for the new PR when they come back from GitHub
  return { ok: done(url, body, bodyLeftOut, !!tab), output };
}

/** The Create pull request box: where the branch stands, and the button that pushes it if it needs it and opens GitHub's compare page. */
export function prSpec(story: LocalStoryData): ActionSpec<PrView> {
  return {
    refusal: story.read_only
      ? // a read-only link carries the read-only key, which can't push: say where to open the story, rather than fail on a click
        {
          title: 'Create pull request',
          cant: 'push its branch',
          to: 'push and open the PR',
          story: story.id,
        }
      : null,
    checking: `Checking where ${story.local.branch || 'the branch'} stands on GitHub…`,
    load: () => bridge.ask(ROUTES.prView, { params: PARAMS }),
    loaded: takeView,
    title: () => 'Create pull request',
    lead,
    standing,
    fields,
    blocker: blockerOf,
    goLabel: (view) =>
      view.remote.state === 'same' ? 'Open on GitHub' : 'Push and open on GitHub',
    working: (view) => (view.remote.state === 'same' ? null : `Pushing ${view.branch}…`),
    go: create,
  };
}

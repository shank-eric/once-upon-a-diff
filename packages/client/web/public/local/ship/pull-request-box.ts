import { html as vdom } from '/assets/preact.mjs';
import { plural } from '/assets/terms/text.ts';
import { CopyButton } from '/assets/ui-kit/components/copy-button.ts';
import { CommitList } from './action-dialog.ts';
import type { PrView } from '/assets/types.ts';

/** Longest compare link to hand GitHub; past it the body is left out and copied instead. */
const MAX_URL = 7000;

/** A ref as a compare-link path: each part encoded, the slashes kept (test/cypress-fixes). */
const refPath = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');

/** GitHub's compare page for the PR, with the title and body when the link isn't too long for the body. */
export function compareUrl({
  repo,
  base,
  branch,
  title,
  body,
}: {
  repo: string;
  base: string;
  branch: string;
  title: string;
  body: string;
}): { url: string; bodyLeftOut: boolean } {
  const plain = `https://github.com/${repo}/compare/${refPath(base)}...${refPath(branch)}?expand=1`;
  const withTitle = title ? `${plain}&title=${encodeURIComponent(title)}` : plain;
  const withBody = body ? `${withTitle}&body=${encodeURIComponent(body)}` : withTitle;
  if (withBody.length <= MAX_URL) {
    return { url: withBody, bodyLeftOut: false };
  }
  return { url: withTitle, bodyLeftOut: true };
}

/** What the push would do, and why the box won't push when it can't. */
export function standing(view: PrView) {
  const branch = vdom`<code>${view.branch || ''}</code>`;
  const count = plural(view.to_push.length, 'commit');
  let says;
  switch (view.remote.state) {
    case 'missing':
      says = vdom`<p>${branch} isn't on GitHub yet. Pushing sends ${count}:</p><${CommitList} view=${view} />`;
      break;
    case 'ahead':
      says = vdom`<p>GitHub's ${branch} is behind. Pushing sends ${count}:</p><${CommitList} view=${view} />`;
      break;
    case 'same':
      says = vdom`<p>${branch} is on GitHub and up to date, so there's nothing to push.</p>`;
      break;
    case 'behind':
      says = vdom`<p class="ou-local-pr-stop">GitHub's ${branch} is ahead of this checkout. Pull it, then open this box again.</p>`;
      break;
    case 'diverged':
      says = vdom`<p class="ou-local-pr-stop">GitHub's ${branch} has commits this checkout doesn't, so a push would be refused. Pull them, then open this box again. It never force-pushes.</p>`;
      break;
    default:
      says = vdom`<p class="ou-local-pr-stop">${view.remote.error || "Couldn't reach origin."}</p>`;
  }
  const pull =
    view.pull &&
    vdom`<p>Open PR: <a href="${view.pull.url}" target="_blank" rel="noopener">#${String(view.pull.number)}</a></p>`;
  return vdom`${says}${pull}`;
}

/** Why the box's button is off, or null when it can go. */
export function blockerOf(view: PrView): string | null {
  if (!view.repo) {
    return "This checkout's origin isn't a GitHub repo.";
  }
  if (view.pull) {
    return `${view.branch} already has an open PR.`;
  }
  if (!view.branch || !view.head_sha) {
    return view.remote.error || 'No branch to open a PR from.';
  }
  if (['behind', 'diverged', 'unreachable'].includes(view.remote.state)) {
    return 'Nothing to do here until that is sorted.';
  }
  return null;
}

export function lead(view: PrView) {
  return vdom`<p class="ou-local-muted">${view.repo || 'origin'}: <code>${view.branch || ''}</code> into
    <input name="base" class="ou-local-pr-base" value="${view.base}" aria-label="Base branch" spellcheck="false" /></p>`;
}

export function fields(view: PrView) {
  const draft = view.draft;
  const note = draft
    ? vdom`Title and body handed over by a session (<code>once-upon pr-draft</code>). Edit them here or on GitHub.`
    : vdom`No title and body were handed over. Leave them empty and GitHub fills them from the commits.`;
  return vdom`<label>Title<input name="title" value="${draft ? draft.title : ''}" /></label>
    <label>Body<textarea name="body" rows="12" value="${draft ? draft.body : ''}"></textarea></label>
    <p class="ou-local-muted">${note}</p>`;
}

/** What a field in the box holds. */
export const fieldOf = (form: HTMLFormElement, name: string) =>
  (form.querySelector(`[name="${name}"]`) as HTMLInputElement).value;

/** After the push: where the PR page opened, and the body to copy when the link couldn't carry it. */
export function done(url: string, body: string, bodyLeftOut: boolean, opened: boolean) {
  const where = opened
    ? vdom`GitHub's Create pull request page is open in a new tab. Check it there and click <b>Create pull request</b>.`
    : vdom`Open <a href="${url}" target="_blank" rel="noopener">GitHub's Create pull request page</a>, check it, and click <b>Create pull request</b>.`;
  const copy =
    bodyLeftOut &&
    vdom`<p>The body is too long for the link, so it's left out there. <${CopyButton} text=${body} onFailed=${() => "Couldn't copy"} attrs=${{ 'data-pr-copy-body': true }}>Copy body</${CopyButton}> and paste it in.</p>`;
  return vdom`<p class="ou-local-pr-ok">${where}</p>${copy}`;
}

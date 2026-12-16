/*
 * What the freshness line, its "Since you read it" banner and their model draw: pure over the part's state, so
 * freshness-part.ts keeps the state and the asking.
 */
import { html } from '/assets/preact.mjs';
import { Banner } from '@once-upon-a-diff/ui-kit/components/banner';
import { Busy } from '@once-upon-a-diff/ui-kit/components/busy';
import { plural, shortSha } from '@once-upon-a-diff/terms/text';
import type { SinceModel } from './type.ts';
import type { PanelContext } from '../../host/context.ts';
import type { Chapter, Freshness, StoryRequest } from '@once-upon-a-diff/contracts/types';

const UPDATE_TITLE =
  'Adds a “Since you read it” chapter for the new commits, first, and keeps the chapters you read';
const RETELL_TITLE = 'A whole new story at the latest commit, for a rebase or a big rework';

/** The part's own state, which render() and the asking change and the views read. */
export interface FreshState {
  fresh: Freshness | null;
  request: StoryRequest | null; // the pulse's request: a session is at work on the story
  progress: { text: string; detail: string } | null; // the request line as render() worked it out
  asking: boolean; // an Update or Re-tell is out
  asked: 'update' | 'retell' | null; // the one that was asked for
  round: number; // a draw of the line: an answer to an ask from before it shows nothing on it
}

/** ", in chapter 1, chapter 3" for the chapters that list the changed files */
const inChapters = (context: PanelContext, touched: number[]) =>
  touched.length ? `, in ${touched.map(context.story.chapterName).join(', ')}` : '';

/** The in-progress line, with a spinner, for the pulse's request (null when there is none). */
const progressView = (progress: FreshState['progress']) =>
  progress &&
  html`<${Busy}>${progress.text}${progress.detail && html` <span class="ou-why">${progress.detail}</span>`}</${Busy}>`;

/**
 * A story updated in place (no "Since you read it" chapter for the update): say so at the top, with what the new
 * commits changed and a link to GitHub's diff of just them, so what's new stays apart from what they'd seen.
 */
function updatedView(context: PanelContext, freshness: Freshness) {
  const { data } = context.story;
  const updated = freshness.updated;
  if (!updated) {
    return null;
  }
  const commits = updated.newer == null ? 'New commits' : plural(updated.newer, 'new commit');
  const files = (updated.changed_files || []).length;
  const changed = files
    ? `. They changed ${plural(files, 'file')}${inChapters(context, updated.chapters_touched || [])}`
    : '';
  const url = context.rangeLink(data.pr && data.pr.url, updated);
  const how = updated.retold
    ? 're-told from scratch'
    : 'updated in place, with no “Since you read it” chapter';
  const range = `${shortSha(updated.from)}..${shortSha(updated.to)}`;
  const link =
    url &&
    html` <a href=${url} title=${`GitHub's Files changed for ${range} only`}>See just what's new on GitHub</a>`;
  return html`<b>${commits} since ${shortSha(updated.from)}</b>: the story was ${how}${changed}.${link} <span class="ou-why">Up to date with ${shortSha(freshness.story_head)}</span>`;
}

const askLabel = (
  asked: FreshState['asked'],
  which: 'update' | 'retell',
  text: string,
  askedText: string,
) => (asked === which ? askedText : text);

function retellButton(state: FreshState, ask: (retell: boolean) => void) {
  const { asking, asked } = state;
  return html`<button class="ou-update" data-retell="1" title=${RETELL_TITLE} disabled=${asking || !!asked} onClick=${() => ask(true)}>${askLabel(asked, 'retell', 'Re-tell from scratch', 'Re-tell asked for')}</button>`;
}

function staleWhat(freshness: Freshness): string {
  const subject = freshness.local ? 'the branch' : 'the PR';
  if (freshness.rewritten) {
    return freshness.local
      ? 'the branch was amended or rebased since'
      : 'the PR was rebased or force-pushed since';
  }
  return freshness.newer == null
    ? `${subject} has newer commits`
    : `${subject} has ${plural(freshness.newer, 'newer commit')}`;
}

function staleView(
  context: PanelContext,
  state: FreshState,
  freshness: Freshness,
  ask: (retell: boolean) => void,
) {
  const { asking, asked } = state;
  const line = progressView(state.progress);
  const retell = retellButton(state, ask);
  const files = (freshness.changed_files || []).length;
  const changed = files
    ? ` (${plural(files, 'file')} changed${inChapters(context, freshness.chapters_touched || [])})`
    : '';
  // an amend is what a local story's Update is for; a PR's rebase is better told again
  const rebased =
    freshness.rewritten &&
    !freshness.local &&
    html`<span class="ou-why">It was rebased, so a re-tell is likely the better fit.</span>`;
  const update = html`<button class="ou-update" data-retell="0" title=${UPDATE_TITLE} disabled=${asking || !!asked} onClick=${() => ask(false)}>${askLabel(asked, 'update', 'Update (new commits)', 'Update asked for')}</button>`;
  // no Update or Re-tell while a session is at work on the story: it would only queue a second request
  const buttons = line || (context.opts.requestUpdate && html`${update}${retell}${rebased}`);
  return html`Story is for ${shortSha(freshness.story_head)}; ${staleWhat(freshness)}${changed}.${buttons}`;
}

function unknownView(
  context: PanelContext,
  state: FreshState,
  freshness: Freshness,
  ask: (retell: boolean) => void,
) {
  const line = progressView(state.progress);
  // a local story whose told commit git can't read has nothing to update from: it falls back to Re-tell
  const fallback =
    !line && freshness.local && context.opts.requestUpdate && html` ${retellButton(state, ask)}`;
  return html`${freshness.error && html`<span class="ou-why" title=${freshness.error}>Can't tell whether the story is up to date</span>`}${line}${fallback}`;
}

function lineView(
  context: PanelContext,
  state: FreshState,
  freshness: Freshness | null,
  ask: (retell: boolean) => void,
) {
  const line = progressView(state.progress);
  if (!freshness || freshness.state === 'n/a') {
    return line;
  }
  if (freshness.state === 'current') {
    return html`${updatedView(context, freshness) || html`<span class="ou-why">Up to date with ${shortSha(freshness.story_head)}</span>`}${line && ' '}${line}`;
  }
  if (freshness.state === 'unknown') {
    return unknownView(context, state, freshness, ask);
  }
  return staleView(context, state, freshness, ask);
}

/** The line under the toolbar. */
export function freshnessView(
  context: PanelContext,
  state: FreshState,
  ask: (retell: boolean) => void,
) {
  const fresh = state.fresh;
  const stale = !!fresh && fresh.state === 'stale';
  return html`<div class=${stale ? 'ou-fresh ou-stale' : 'ou-fresh'}>${lineView(context, state, fresh, ask)}</div>`;
}

/** GitHub's diff of just a "Since you read it" chapter's commits (the filter here shows the files they touched, but each file's whole PR diff). */
function sinceLink(
  context: PanelContext,
  since: NonNullable<Chapter['since']>,
  range: string,
): SinceModel['link'] {
  const prUrl = context.story.data.pr && context.story.data.pr.url;
  const url = context.rangeLink(prUrl, since);
  const all = url && context.backFromRange(prUrl, since);
  if (url && all) {
    return { kind: 'here', all };
  }
  return url ? { kind: 'url', url, range } : null;
}

/** At the top of a "Since you read it" chapter: which commits it covers, and that the rest is as they read it. */
export function sinceModel(context: PanelContext, chapter: Chapter | null): SinceModel | null {
  const { data } = context.story;
  if (!chapter || !chapter.since) {
    return null;
  }
  const count = chapter.since.commits;
  const what = `${count == null ? 'The commits' : plural(count, 'commit')} since you read the story`;
  const rest = data.chapters.some((other) => !other.since)
    ? ' The chapters after this one are as you read them.'
    : '';
  const range = `${shortSha(chapter.since.from)}..${shortSha(chapter.since.to)}`;
  return { what, range, rest, link: sinceLink(context, chapter.since, range) };
}

export function sinceView(since: SinceModel | null) {
  if (!since) {
    return null;
  }
  const { link } = since;
  const linkView =
    link && link.kind === 'here'
      ? html` You're on GitHub's diff of just these commits. <a href=${link.all}>All of the PR's changes</a>`
      : link &&
        html` <a href=${link.url} title=${`GitHub's Files changed for ${link.range} only`}>See just these commits' changes on GitHub</a>`;
  return html`<${Banner} tone="accent" class="ou-since"><b>${since.what}</b>, ${since.range}. This step shows only the files they touched.${since.rest}${linkView}</${Banner}>`;
}

/*
 * Screens: the screenshots a local story's chapter shows beside its text (chapter.shots, from the story folder's shots/). The
 * block is drawn under the chapter's text, only when the chapter has shots and the host can fetch them (opts.shots: the extension
 * has none). render() starts the fetch of each shot of the step on screen, once, and the view draws what has come: a figure with
 * its caption, what the screen ran on, the commit it was shot at, and links to the places in the diff it shows. A click on the
 * picture opens it large.
 */
import { html } from '/assets/preact.mjs';
import { Chip } from '@once-upon-a-diff/ui-kit/components/chip';
import { Dialog } from '@once-upon-a-diff/ui-kit/components/dialog';
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { PanelContext } from '../host/context.ts';
import type { Chapter, ChapterShot } from '@once-upon-a-diff/contracts/types';

/** A shot's picture as fetched: the data: URL, or the fact that it could not be. */
type Loaded = { url: string } | 'loading' | 'failed';

const SOURCE_NAME = { mocks: 'mocks', 'local-stack': 'local stack' } as const;

export function createShots(context: PanelContext) {
  const { opts, shell } = context;
  const loaded = new Map<string, Loaded>(); // by the shot's file name, which is the story's
  let enlarged: ChapterShot | null = null;

  const shotsOf = (chapter: Chapter | null): ChapterShot[] =>
    opts.shots && chapter?.shots ? chapter.shots : [];

  async function fetchShot(file: string) {
    loaded.set(file, 'loading');
    try {
      const answer = await opts.shots!.load(file);
      loaded.set(file, { url: `data:${answer.mime};base64,${answer.data}` });
    } catch {
      loaded.set(file, 'failed');
    }
    shell.redraw();
  }

  /** The step on screen changed: fetches the shots it lists that were not fetched before, and closes the large view. */
  function render() {
    enlarged = null;
    for (const shot of shotsOf(context.chapter())) {
      if (!loaded.has(shot.file) || loaded.get(shot.file) === 'failed') {
        void fetchShot(shot.file);
      }
    }
  }

  /** "Shows: <ref>, <ref>": jump links to the lines of the diff the screen is of (the chapter's refs it names). */
  function showsView(shot: ChapterShot): VNode | null {
    const links = (shot.refs || []).flatMap((id) => {
      const ref = context.refs.refById(id);
      if (!ref) {
        return [];
      }
      const label = ref.label || `${ref.path}${ref.start ? `:${ref.start}` : ''}`;
      const props = context.refs.jumpProps(ref.path, context.refs.lineOf(ref), ref.moved);
      return [html`<code ...${props}>${label}</code>`];
    });
    if (!links.length) {
      return null;
    }
    return html`<p class="ou-shot-shows ou-quiet">Shows: ${links.flatMap((link, i) => (i ? [', ', link] : [link]))}</p>`;
  }

  function pictureView(shot: ChapterShot) {
    const picture = loaded.get(shot.file);
    if (picture && typeof picture === 'object') {
      return html`<button type="button" class="ou-shot-open" title="Open large" onClick=${() => {
        enlarged = shot;
        shell.redraw();
      }}><img src=${picture.url} alt=${shot.caption} width=${shot.width || undefined} height=${shot.height || undefined} /></button>`;
    }
    return html`<p class="ou-shot-wait ou-quiet" role="status">${picture === 'failed' ? 'This screen could not be loaded.' : 'Loading the screen…'}</p>`;
  }

  /** The chips under a picture: what the screen ran on, and the commit it was shot at. */
  function chipsView(shot: ChapterShot) {
    const commit = shot.at
      ? html`<${Chip} title="The commit the screen was shot at">${shot.at.slice(0, 7)}</${Chip}>`
      : null;
    return html`<div class="ou-ui-chips"><${Chip} title="What the screen ran on">${SOURCE_NAME[shot.source]}</${Chip}>${commit}</div>`;
  }

  function figureView(shot: ChapterShot) {
    return html`<figure class="ou-shot" data-shot=${shot.id}>${pictureView(shot)}<figcaption>${shot.caption}</figcaption>${chipsView(shot)}${showsView(shot)}</figure>`;
  }

  function largeView() {
    const picture = enlarged && loaded.get(enlarged.file);
    if (!enlarged || !picture || typeof picture !== 'object') {
      return null;
    }
    return html`<${Dialog} class="ou-shot-dialog" onClose=${() => {
      enlarged = null;
      shell.redraw();
    }}><img src=${picture.url} alt=${enlarged.caption} /><p>${enlarged.caption}</p></${Dialog}>`;
  }

  /** The Screens block for the step on screen, or null when it has no shots to show. */
  function view(): VNode | null {
    const shots = shotsOf(context.chapter());
    if (!shots.length) {
      return null;
    }
    return html`<section class="ou-shots"><h3 class="ou-h">Screens</h3>${shots.map(figureView)}${largeView()}</section>`;
  }

  return { render, view };
}

export type Shots = ReturnType<typeof createShots>;

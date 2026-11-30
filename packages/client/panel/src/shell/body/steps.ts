/*
 * The step list at the top of the body: the Overview and a row for each chapter, with its progress and tags.
 */
import { html } from '/assets/preact.mjs';
import { Chip } from '@once-upon-a-diff/ui-kit/components/chip';
import type { PanelContext } from '../../host/context.ts';

const stripChapterPrefix = (title: string) => title.replace(/^Chapter \d+:\s*/, '');

export function stepList(context: PanelContext) {
  const { story, state } = context;
  const { data } = story;
  const overview = html`<li data-n="0" class=${state.n === 0 ? 'ou-current' : undefined} onClick=${() => {
    context.count('panel.step.jump');
    context.navigation.go(0);
  }}>Overview <span class="ou-count">(${data.files.length})</span></li>`;
  const steps = context.steps().map((step, index) => {
    const number = index + 1;
    const prefix = story.isNew(number)
      ? html`<${Chip} tone="accent" strong size="sm" class="ou-new">New</${Chip}> `
      : `${story.chapterNumber(number)}. `;
    const done = context.viewed.stepProgress(number);
    const progress = step.unwritten
      ? html`<span class="ou-stepprog ou-writing" title="This chapter is being written">writing</span>`
      : html`<span class=${done?.done ? 'ou-stepprog ou-done' : 'ou-stepprog'} data-prog-for=${number} title=${done ? done.title : undefined}>${done ? done.text : null}</span>`;
    const classes = [
      number === state.n && 'ou-current',
      context.working.stepChanging(number) && 'ou-changing',
    ]
      .filter(Boolean)
      .join(' ');
    return html`<li data-n=${number} class=${classes || undefined} onClick=${() => {
      context.count('panel.step.jump');
      context.navigation.go(number);
    }}>${prefix}${stripChapterPrefix(step.title)} <span class="ou-count">(${step.files.length})</span>${progress}${context.working.stepTag(number)}${context.marks.stepTags(number)}</li>`;
  });
  return [overview, ...steps];
}

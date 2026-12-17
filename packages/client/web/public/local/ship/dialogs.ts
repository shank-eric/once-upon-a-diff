import { html } from '/assets/preact.mjs';
import { closeDialog } from '/assets/local/actions.ts';
import { ActionDialog } from './action-dialog.ts';
import { prSpec } from './pull-request.ts';
import { pushSpec } from './push-ahead.ts';
import type { LocalStoryData } from '/assets/local/page.ts';
import type { DialogName } from '/assets/local/store.ts';

export function DialogHost(props: { story: LocalStoryData; dialog: DialogName | null }) {
  const { story, dialog } = props;
  if (!dialog) {
    return null;
  }
  return html`<${ActionDialog} key=${dialog} spec=${(dialog === 'push' ? pushSpec(story) : prSpec(story)) as never} onClose=${closeDialog} />`;
}

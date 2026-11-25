/*
 * Update or Re-tell clicked on the freshness line: ask for it, and say what was asked.
 */
import type { PanelContext } from '../host/context.ts';
import type { FreshState } from './freshness-view.ts';

export async function askForUpdate(context: PanelContext, state: FreshState, retell: boolean) {
  const { opts, shell } = context;
  if (state.asking || state.asked) {
    return;
  }
  const mine = state.round;
  state.asking = true;
  shell.redraw(); // all the buttons go off at once
  try {
    await opts.requestUpdate!(state.fresh!.story_head, { retell }); // the buttons show only with both
    if (mine === state.round) {
      state.asked = retell ? 'retell' : 'update';
      shell.redraw();
    }
    shell.message(
      retell
        ? 'Asked for a new story from scratch. A Claude session picks it up from the inbox.'
        : 'Asked for a “Since you read it” chapter for the new commits. A Claude session picks it up from the inbox.',
    );
  } catch (e) {
    if (mine === state.round) {
      state.asking = false;
      shell.redraw();
    }
    shell.message(
      `Couldn't ask for an update: ${e && (e as Error).message ? (e as Error).message : e}`,
    );
  }
}

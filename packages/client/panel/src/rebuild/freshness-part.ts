// The request line's minutes come from the clock when render() works them out, not when something else draws the panel.
import { requestLine } from './freshness/index.ts';
import { askForUpdate } from './freshness/ask.ts';
import { freshnessView, sinceModel, sinceView } from './freshness/view.ts';
import type { FreshState } from './freshness/view.ts';
import type { PanelContext } from '../host/context.ts';
import type { Chapter, StoryRequest } from '@once-upon-a-diff/contracts/types';

export function createFreshness(context: PanelContext) {
  const { opts, shell } = context;
  const state: FreshState = {
    fresh: null,
    request: null,
    progress: null,
    asking: false,
    asked: null,
    round: 0,
  };

  async function refresh() {
    if (!opts.freshness) {
      // nothing to ask, but a request line's "(N min ago)" moves on with the clock
      if (state.request) {
        render();
      }
      return;
    }
    try {
      state.fresh = await opts.freshness();
    } catch (e) {
      state.fresh = { state: 'unknown', error: (e && (e as Error).message) as string | null };
    }
    render();
    context.marks.render();
  }

  const ask = (retell: boolean) => askForUpdate(context, state, retell);

  /** When the request ends the story has a new version (or it failed), so freshness is asked again to bring Update back, or not. */
  function setRequest(next: StoryRequest | null | undefined) {
    const value = next || null;
    if (JSON.stringify(value) === JSON.stringify(state.request)) {
      return;
    }
    const ended = !!state.request && !value;
    state.request = value;
    render();
    if (ended) {
      refresh();
    }
  }

  /** Works out the in-progress line, and has the panel draw it. */
  function render() {
    state.round++;
    state.asking = false;
    state.asked = null;
    // a rebuild has its own status line under the toolbar, so only the other requests say so here, unless Update is what they replace
    state.progress =
      state.request && (state.request.kind !== 'rebuild' || state.fresh?.state === 'stale')
        ? requestLine(state.request)
        : null;
    shell.redraw();
  }

  return {
    get current() {
      return state.fresh;
    },
    refresh,
    render,
    setRequest,
    view: () => freshnessView(context, state, ask),
    sinceModel: (chapter: Chapter | null) => sinceModel(context, chapter),
    sinceView,
  };
}

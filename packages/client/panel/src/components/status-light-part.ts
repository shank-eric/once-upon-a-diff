// The hint and the who line each keep their own state, reset when its markup changes: a reply in flight then lands on the old state and shows nothing.
import { askHintHtml, askWhoHtml, healthChecks, markOf } from './status-light/index.ts';
import { hooksFor } from './status-light/hooks.ts';
import { healthView, hintView, lightView, whoView } from './status-light/view.ts';
import { freshListenUi } from './status-light/listen.ts';
import { freshLightState } from './status-light/state.ts';
import type { PanelContext } from '../host/context.ts';
import type { StatusLightHealth } from './status-light/index.ts';
import type { StatusError } from '@once-upon-a-diff/contracts/types';

export function createStatusLight(context: PanelContext) {
  const { opts, shell } = context;
  const state = freshLightState();

  const hintHooks = hooksFor(
    context,
    state,
    () => state.repoUi,
    () => ({ scope: 'repo', repo: (state.health as StatusLightHealth).repo as string }),
  );
  const whoHooks = hooksFor(
    context,
    state,
    () => state.storyUi,
    () => ({ scope: 'story' }),
  );

  // what the last answer says

  function render(result: StatusLightHealth) {
    state.level = result.level;
    state.tooltip =
      result.checks.map((check) => `${markOf(check)} ${check.name}: ${check.detail}`).join('\n') +
      '\n(click for details)';
    state.checks = result.checks;
    renderWho(result);
    renderHint(result);
    shell.redraw();
  }

  function renderHint(result: StatusLightHealth) {
    const showHint = opts.ask && result.level !== 'ok' && !result.listening;
    state.hintHidden = !showHint;
    if (!showHint) {
      return;
    }
    const canStart = !!opts.listen && !!result.repo && !!result.prompt;
    const markup = String(askHintHtml(result, canStart));
    // drawn on every refresh, so only when it changes (a Start listening note stays put)
    if (state.hintMarkup === markup) {
      return;
    }
    state.hintMarkup = markup;
    state.repoUi = freshListenUi();
    state.detailsOpen = false;
  }

  function renderWho(result: StatusLightHealth) {
    const markup = opts.ask ? String(askWhoHtml(result, !!opts.listen)) : '';
    state.whoHidden = !markup;
    // drawn only when it changes, so a Start listening note stays put
    if (state.whoMarkup === markup) {
      return;
    }
    state.whoMarkup = markup;
    state.storyUi = freshListenUi();
  }

  async function refresh() {
    if (!opts.status) {
      return;
    }
    try {
      state.health = healthChecks(await opts.status());
    } catch (err) {
      state.health = healthChecks(null, (err || {}) as Partial<StatusError>);
    }
    render(state.health);
  }

  if (opts.status) {
    refresh();
  }

  return {
    get current() {
      return state.health;
    },
    refresh,
    lightView: () => lightView(context, state),
    healthView: () => healthView(state),
    hintView: () => hintView(state, hintHooks),
    whoView: () => whoView(state, whoHooks),
  };
}

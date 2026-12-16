import { html, useState } from '/assets/preact.mjs';
import { ROUTES } from '/assets/contracts/routes.ts';
import type { BoardCard, BoardSession } from '/assets/types.ts';
import { compactAge } from '/assets/terms/time.ts';
import { FocusButton, SessionLink, type Api } from '/assets/board/shared.ts';
import { act, reviewCard, typeInto } from '/assets/board/columns/actions.ts';
import { AgentNotes } from '/assets/board/columns/agent.ts';
import { ContextMeter } from '/assets/ui-kit/components/meter.ts';
import { Disclosure } from '/assets/ui-kit/components/disclosure.ts';
import { CopyButton } from '/assets/ui-kit/components/copy-button.ts';
import { ActionButton } from '/assets/ui-kit/components/action-button.ts';
/** `showAge`: the card has several sessions, so each says its own age (a one-session card's age is its meta line's). */
export function Session(props: { session: BoardSession; now: number; showAge: boolean }) {
  const { session, now, showAge } = props;
  const time = showAge ? compactAge(session.since, now) : '';
  return html`<li class=${`ou-board-session ou-board-s-${session.status}`} title=${session.cwd}>
    <span class="ou-board-mark" aria-hidden="true">●</span> <strong>${session.title}</strong> <span class="ou-local-muted">${session.status}${time && ` · ${time}`}</span><${ContextMeter} context=${session.context} />
    ${session.detail && html`<div class="ou-board-agent-note ou-local-muted">${session.detail}</div>`}
  </li>`;
}

/** An agent card's "from <parent session>": a link that brings the parent's iTerm tab forward when it can. */
export function From(props: { card: BoardCard; api: Api }) {
  const { card, api } = props;
  if (!card.parent) {
    return 'its session has ended';
  }
  return card.can_focus && card.focus_session
    ? html`from <${FocusButton} bridge=${api.bridge} session=${card.focus_session} class="ou-board-from" title="Bring the parent session's iTerm tab to the front">${card.parent}</${FocusButton}>`
    : html`from ${card.parent}`;
}

/** "listening: <session>" on a story's card: its own listener, linked to the session when its tab is known. */
export function Listening(props: { listening: NonNullable<BoardCard['listening']>; api: Api }) {
  const { listening, api } = props;
  return html`<div class="ou-local-muted ou-board-listening">listening: <${SessionLink} bridge=${api.bridge} session=${listening.session} canFocus=${listening.can_focus} name=${listening.title || listening.consumer} title="Bring the listening session's iTerm tab to the front" /></div>`;
}

/**
 * Build story: types the card's line into an idle session of the card, or a finished author's launching session (the
 * bridge picks it and says why when none is). When it can't be typed, Copy hands you the line to paste where you like.
 */
export function Build(props: { card: BoardCard; api: Api }) {
  const { card, api } = props;
  const build = card.build as NonNullable<BoardCard['build']>;
  const label = build.blocked ? `Build story (${build.blocked})` : 'Build story';
  const title = build.blocked || `Types ${build.prompt} into the session`;
  const run = () =>
    build.session
      ? typeInto(api, {
          kind: 'build',
          session: build.session,
          line: build.prompt,
          repo: null,
          card: card.id,
        })
      : undefined;
  const copy =
    build.blocked &&
    html`<${CopyButton} text=${build.prompt} class="ou-ui-copy" title=${`Copy: ${build.prompt}`} attrs=${{ 'data-copy-build': card.id }}>Copy</${CopyButton}>`;
  return html`<${ActionButton} class="ou-board-build" attrs=${{ 'data-build': build.session, 'data-prompt': build.prompt }} disabled=${!!build.blocked} onClick=${run} title=${title}>${label}</${ActionButton}>${copy}`;
}

/** Review: a storyless review of the card's branch (the diff, Create pull request and Push), on the local story page. Again on a storyless review, it re-pins it to the branch's tip. */
export function Review(props: { card: BoardCard; api: Api }) {
  const { card, api } = props;
  const title = `The diff of ${card.review?.branch}, with Create pull request and Push, without a story`;
  return html`<${ActionButton} class="ou-board-open" attrs=${{ 'data-review': card.id }} onClick=${() => reviewCard(api, card.id)} title=${title}>Review</${ActionButton}>`;
}

/** Whether an agent card's Finish applies: the agent has finished or is waiting on a question, not working or parked on your review. */
export const finishable = (card: BoardCard) =>
  card.kind === 'agent' &&
  card.agents.length === 1 &&
  !card.agents[0].review &&
  ['waiting', 'done', 'failed', 'stopped'].includes(card.agents[0].state);

/** Finish: clears a finished agent's card now (the bridge writes the ledger's `[done]` line for one that was still waiting on a question). */
export function finishAgent(api: Api, card: BoardCard): Promise<void> | undefined {
  const agent = card.agents[0];
  const sid = agent.sid;
  if (
    agent.state === 'waiting' &&
    !window.confirm(
      `${agent.name} is still waiting on a question. ${
        agent.held_commit
          ? `Finish records ${agent.held_commit.slice(0, 7)} so a deploy can land the card. `
          : ''
      }Finish it and write a [done] line to the ledger?`,
    )
  ) {
    return;
  }
  return act(
    'finish it',
    () => api.bridge.ask(ROUTES.boardAgentFinish, { body: { sid, name: agent.name } }),
    api,
  );
}

/** Minutes until a finished agent's card leaves on its own, or 0 when it has no timer. */
export const minutesLeft = (agent: BoardCard['agents'][number], now: number) =>
  agent.clears_at ? Math.max(1, Math.ceil((Date.parse(agent.clears_at) - now) / 60000)) : 0;

/** What a finished agent's card says beyond its agent line (which has the outcome and notes path): when the card leaves on its own. */
export function Finished(props: { card: BoardCard; now: number }) {
  const { card, now } = props;
  const agent = card.agents[0];
  if (card.kind !== 'agent' || !agent) {
    return null;
  }
  const left = minutesLeft(agent, now);
  return html`${left > 0 && html`<div class="ou-local-muted ou-board-meta" data-agent-clears>leaves the board in ${left} min unless it does something more</div>`}`;
}

/** The agent of a finished agent's own card that the bridge summed up (`summary`), or null. */
export const summed = (card: BoardCard) =>
  card.kind === 'agent' && card.agents.length === 1 && card.agents[0].summary
    ? card.agents[0]
    : null;

/**
 * A finished agent's own card in brief, in place of its agent line: what it did, why it is done, and one meta line (its
 * session, when it finished, when the card leaves). Its outcome and task are the card's hover text.
 */
export function Summary(props: { card: BoardCard; now: number; api: Api }) {
  const { card, now, api } = props;
  const [open, setOpen] = useState(false);
  const agent = card.agents[0];
  const summary = agent.summary as NonNullable<typeof agent.summary>;
  const time = compactAge(card.since, now);
  const left = minutesLeft(agent, now);
  const where = card.parent ? html`<${From} card=${card} api=${api} />` : 'session ended';
  const when = time && ` · ${time === 'now' ? 'just now' : `${time} ago`}`;
  return html`${summary.did && html`<div class="ou-board-detail" data-agent-did>${summary.did}</div>`}
    <div class="ou-board-detail" data-agent-why>${summary.why}</div>
    <div class="ou-local-muted ou-board-meta" data-agent-meta>${where}${when}${left > 0 && html` · <span data-agent-clears>leaves in ${left} min</span>`}</div>
    ${agent.notes && html`<${Disclosure} open=${open} onToggle=${() => setOpen(!open)} class="ou-board-fold ou-local-muted" attrs=${{ 'data-notes-toggle': true }} title="Show or hide the notes path">${' '}notes</${Disclosure}>`}
    ${agent.notes && open && html`<${AgentNotes} path=${agent.notes} api=${api} />`}`;
}

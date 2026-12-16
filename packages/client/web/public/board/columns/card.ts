/** A card other than a Backlog item, and its parts: the PR's chips, its sessions, its parent, its listener and its buttons. */
import { html } from '/assets/preact.mjs';
import type { BoardCard } from '/assets/types.ts';
import { ago, compactAge } from '/assets/terms/time.ts';
import { gateText, repoName } from '/assets/terms/text.ts';
import { CardTrees, isTouch, RecordFix, useFocus, type Api } from '/assets/board/shared.ts';
import { HoldControl } from '/assets/board/hold.ts';
import { openStory } from '/assets/board/columns/actions.ts';
import { CardPrText } from '/assets/board/columns/pr-text.ts';
import { AgentList } from '/assets/board/columns/agent.ts';
import { answerBits, type AnswerBits } from '/assets/board/columns/story-answers.ts';
import { cardChips, cardNotes, parkedAge, parkedSince } from '/assets/board/columns/card-facts.ts';
import {
  Build,
  Finished,
  From,
  Listening,
  Review,
  Session,
  Summary,
  finishAgent,
  finishable,
  summed,
} from '/assets/board/columns/card-parts.ts';
import { Chip, Chips } from '/assets/ui-kit/components/chip.ts';
import { SubagentList } from '/assets/ui-kit/components/subagents.ts';
import { ActionButton } from '/assets/ui-kit/components/action-button.ts';

export { parkedAge };

function placeAge(card: BoardCard, now: number): string {
  const merged =
    card.pr?.state === 'merged' && compactAge(card.since, now)
      ? `merged ${ago(card.since, now)}`
      : '';
  // a building card's age is in its building note: one age a card
  const time = card.building || parkedAge(card, now) ? '' : compactAge(parkedSince(card), now);
  return merged || time;
}

/** A card's one meta line: its PR's link, where it is (repo and branch), and when (merged, or how long ago). */
function Place(props: { card: BoardCard; now: number }) {
  const { card, now } = props;
  const pr = card.pr;
  const where = [card.repo && card.kind !== 'agent' ? repoName(card.repo) : '', card.branch]
    .filter(Boolean)
    .join(' · ');
  const prLink = pr && html`<a href=${pr.url} target="_blank" rel="noopener">PR #${pr.number}</a>`;
  const parts = [prLink, where, placeAge(card, now)].filter(Boolean);
  return html`<div class="ou-local-muted ou-board-meta">${parts.flatMap((part, index) => (index ? [' · ', part] : [part]))}</div>`;
}

/** The top of a card, under its title: a finished agent in brief, or who it is from, whether it is leaving, and where and when. */
function CardTop(props: {
  card: BoardCard;
  brief: BoardCard['agents'][number] | null;
  now: number;
  api: Api;
}) {
  const { card, brief, now, api } = props;
  if (brief) {
    return html`<${Summary} card=${card} now=${now} api=${api} />`;
  }
  return html`${card.kind === 'agent' && html`<div class="ou-local-muted ou-board-meta"><${From} card=${card} api=${api} /></div>`}
    <${Finished} card=${card} now=${now} />
    <${Place} card=${card} now=${now} />`;
}

function SessionStatus(props: { card: BoardCard }) {
  const { card } = props;
  const session = card.sessions[0];
  if (card.kind !== 'session' || !session) {
    return null;
  }
  return html`<div class="ou-local-muted">${session.status}${session.branch && session.branch !== card.branch ? ` on ${session.branch}` : ''}</div>`;
}

function WorkSessions(props: { card: BoardCard; now: number }) {
  const { card, now } = props;
  if (card.kind !== 'work' || card.sessions.length === 0) {
    return null;
  }
  return html`<ul class="ou-board-sessions">${card.sessions.map((each) => html`<${Session} key=${each.id} session=${each} now=${now} showAge=${card.sessions.length > 1} />`)}</ul>`;
}

/** The middle of a card: what is going on, its listener, its labels, and its sessions and agents. */
function CardBody(props: {
  card: BoardCard;
  hasBrief: boolean;
  bits: AnswerBits;
  now: number;
  api: Api;
}) {
  const { card, hasBrief, bits, now, api } = props;
  const gates = card.agents.filter((agent) => agent.gate).map(gateText);
  const chips = cardChips(card, bits);
  const isAgent = card.kind === 'agent';
  return html`${cardNotes(card, now).map((note) => html`<div class="ou-board-detail">${note}</div>`)}
    ${card.listening && html`<${Listening} listening=${card.listening} api=${api} />`}
    ${card.kind === 'session' && card.detail && html`<div class="ou-board-detail">${card.detail}</div>`}
    ${gates.length > 0 && html`<${Chips} class="ou-board-gates" items=${gates} />`}
    ${chips.length > 0 && html`<${Chips} items=${chips} />`}
    <${SessionStatus} card=${card} />
    <${WorkSessions} card=${card} now=${now} />
    ${card.agents.length > 0 && !hasBrief && html`<${AgentList} agents=${card.agents} now=${now} api=${api} byEditor=${!isAgent} />`}
    ${card.subagents && !isAgent && html`<${SubagentList} subagents=${card.subagents} now=${now} />`}
    <${CardTrees} card=${card} now=${now} api=${api} />`;
}

const OPEN_CLASS = { loud: 'ou-board-open', quiet: 'ou-board-story-quiet' } as const;

function WorkButtons(props: { card: BoardCard; api: Api }) {
  const { card, api } = props;
  const storyless = !card.story || card.story.storyless;
  // a card that began as exactly one backlog item can hold or release it; with several, which one would be a guess
  const source = card.from_backlog;
  return html`${card.build && html`<${Build} card=${card} api=${api} />`}
      ${card.review && storyless && html`<${Review} card=${card} api=${api} />`}
      ${card.outside && html`<${RecordFix} card=${card} api=${api} />`}
      ${source?.length === 1 && html`<${HoldControl} id=${source[0].id} hold=${source[0].hold} api=${api} />`}
      ${finishable(card) && html`<${ActionButton} class="ou-board-finish" attrs=${{ 'data-finish-agent': card.id }} onClick=${() => finishAgent(api, card)} title="Clears this card now. It comes back only if the agent does something more">Finish</${ActionButton}>`}`;
}

function FocusTab(props: {
  card: BoardCard;
  focus: (session: string) => Promise<void> | void;
  switching: boolean;
}) {
  const { card, focus, switching } = props;
  if (!card.focus_session) {
    return null;
  }
  const title = card.can_focus
    ? "Bring this session's iTerm tab to the front"
    : 'No iTerm tab is known for this session';
  return html`<button type="button" class="ou-board-focus" data-focus=${card.focus_session} disabled=${!card.can_focus || switching} onClick=${() => focus(card.focus_session as string)} title=${title}>${switching ? 'Switching…' : 'Open in iTerm'}</button>`;
}

function StoryButtons(props: { card: BoardCard; bits: AnswerBits; api: Api }) {
  const { card, bits, api } = props;
  const story = card.story;
  return html`${bits.tone && story?.url && html`<a class=${OPEN_CLASS[bits.tone]} data-open-story=${bits.tone} href=${`${story.url}${bits.hash}`} target="_blank" rel="noopener">Open story</a>`}
      ${bits.tone && story && !story.url && html`<${ActionButton} class=${OPEN_CLASS[bits.tone]} attrs=${{ 'data-open-local': story.id, 'data-open-story': bits.tone }} onClick=${() => openStory(api, story.id)} title="Opens the local story's page">Open story</${ActionButton}>`}
      ${story?.kind === 'local' && story.pr_draft && html`<${CardPrText} story=${story.id} api=${api} />`}`;
}

/** The buttons at the foot of a card. `focus` and `switching` are the card's, so a click on the card and the button share one. */
function CardActions(props: {
  card: BoardCard;
  bits: AnswerBits;
  api: Api;
  focus: (session: string) => Promise<void> | void;
  switching: boolean;
}) {
  const { card, bits, api, focus, switching } = props;
  return html`<div class="ou-board-actions">
      <${WorkButtons} card=${card} api=${api} />
      <${FocusTab} card=${card} focus=${focus} switching=${switching} />
      <${StoryButtons} card=${card} bits=${bits} api=${api} />
    </div>`;
}

/** A card's title, with the age chip beside it when the card has been parked a day or more. */
function TitleRow(props: { card: BoardCard; now: number }) {
  const { card, now } = props;
  const age = parkedAge(card, now);
  const title = html`<div class="ou-board-title" title=${card.title}>${card.title}</div>`;
  if (!age) {
    return title;
  }
  const tone = age.warn ? 'attention' : undefined;
  const state = age.warn ? 'warn' : 'plain';
  return html`<div class="ou-board-title-row">${title}<${Chip} tone=${tone} size="sm" class="ou-board-age" data-parked-age=${state} title="How long this card has waited here">${age.text}</${Chip}></div>`;
}

/** A card other than a Backlog item: its title, where it is, what is going on, its sessions and agents, and its buttons. */
export function Card(props: { card: BoardCard; now: number; api: Api }) {
  const { card, now, api } = props;
  const { switching, focus } = useFocus(api.bridge);
  const bits = answerBits(card);
  const brief = summed(card);
  const hover = brief ? [brief.outcome, brief.task].filter(Boolean).join('\n') : undefined;
  // a click on the card itself (not on one of its links or buttons) raises the session's tab; on a touch screen there is no tab to raise
  const onCard = (event: MouseEvent) => {
    const canRaise = !!card.can_focus && !!card.focus_session && !isTouch();
    const onControl = !!(event.target as Element).closest(
      'a, button, input, textarea, select, label',
    );
    if (canRaise && !onControl) {
      void focus(card.focus_session as string);
    }
  };
  return html`<li class=${`ou-board-card ou-board-c-${card.column}${card.can_focus ? ' ou-board-clickable' : ''}`} data-card=${card.id} data-focus-card=${card.can_focus ? card.focus_session : ''} title=${hover} onClick=${onCard}>
    <${TitleRow} card=${card} now=${now} />
    <${CardTop} card=${card} brief=${brief} now=${now} api=${api} />
    <${CardBody} card=${card} hasBrief=${!!brief} bits=${bits} now=${now} api=${api} />
    <${CardActions} card=${card} bits=${bits} api=${api} focus=${focus} switching=${switching} />
  </li>`;
}

/*
 * The list under the dock's header, drawn from the model render() worked out: the tools, the undo line and each question.
 */
import { Fragment, html } from '/assets/preact.mjs';
import { Disclosure } from '@once-upon-a-diff/ui-kit/components/disclosure';
import { LinkButton } from '@once-upon-a-diff/ui-kit/components/link-button';
import { Elapsed, type Clock } from '@once-upon-a-diff/ui-kit/components/elapsed';
import type { Act, Model, Row, WaitRow } from './questions-state.ts';

/** What the list's buttons and answers call. */
export interface ViewDeps {
  act: (action: Act, id?: string) => Promise<void>;
  nodes: (markupText: string) => unknown;
  clock: Clock;
}

function waitView(clock: Clock, wait: WaitRow) {
  const pulse = wait.state === 'working' && html`<span class="ou-pulse" aria-hidden="true"></span>`;
  const elapsed =
    wait.since && html` · <${Elapsed} since=${wait.since} clock=${clock} class="ou-elapsed" />`;
  const note = wait.note && html`<div class="ou-wnote">${wait.note}</div>`;
  return html`<div class=${`ou-wait ou-wait-${wait.state}`} role="status">${pulse}${wait.text}${elapsed}${note}</div>`;
}

function rowView(deps: ViewDeps, row: Row) {
  const { act, nodes, clock } = deps;
  const { question } = row;
  const id = question.id;
  const verb = row.collapsed ? 'expand' : 'collapse';
  const toggle = html`<${Disclosure} bare open=${!row.collapsed} class="ou-qtoggle" attrs=${{ 'data-qa-act': verb }}
    title=${row.collapsed ? 'Show the answer' : 'Collapse to the question'} onToggle=${() => act(verb, id)} />`;
  const hide = question.dismissed
    ? html`<${LinkButton} type="button" data-qa-act="restore" title="Bring this question back" onClick=${() => act('restore', id)}>Restore</${LinkButton}>`
    : html`<${LinkButton} type="button" data-qa-act="dismiss" title="Hide this question and its answer. Show dismissed brings it back." onClick=${() => act('dismiss', id)}>Dismiss</${LinkButton}>`;
  let keep = null;
  if (row.keep === 'read') {
    keep = html`${' '}<${LinkButton} type="button" data-qa-act="read" title="Mark this answer as read" onClick=${() => act('read', id)}>Mark read</${LinkButton}>`;
  } else if (row.keep === 'unread') {
    keep = html`${' '}<${LinkButton} type="button" data-qa-act="unread" title="Keep this answer flagged as unread until you mark it read" onClick=${() => act('unread', id)}>Mark unread</${LinkButton}>`;
  }
  const answers = row.answers.map(
    (answer) =>
      html`${answer.by && html`<div class="ou-aby">Answered by ${answer.by}</div>`}<div class="ou-a ou-md" data-aat=${answer.watched ? answer.at : undefined}>${nodes(answer.markup)}</div>`,
  );
  return html`<div class=${row.classes} data-qid=${id} key=${id}><div class="ou-qhead">${toggle}<div class="ou-q">${question.text}</div>${hide}</div><div class="ou-qmeta">${row.meta}${keep}</div>${answers}${row.wait && waitView(clock, row.wait)}</div>`;
}

/** The list, under the dock's header: the tools, the undo line and each question (null until the questions are drawn). */
export function listView(deps: ViewDeps, model: Model | null) {
  const { act } = deps;
  if (!model) {
    return null;
  }
  if (model.empty) {
    return html`<p class="ou-quiet">No questions on this story yet.</p>`;
  }
  const { tools } = model;
  // keyed, so a button that goes does not hand its element to the next one
  const buttons = [
    tools.unread && {
      key: 'read-all',
      node: html`<${LinkButton} type="button" data-qa-act="read-all" title="Mark every answer in this story as read" onClick=${() => act('read-all')}>Mark all read</${LinkButton}>`,
    },
    tools.open && {
      key: 'clear',
      node: html`<${LinkButton} type="button" data-qa-act="clear" title="Dismiss every question in this story, on every step. Undo or Show dismissed brings them back." onClick=${() => act('clear')}>Clear conversation</${LinkButton}>`,
    },
    tools.dismissed > 0 && {
      key: 'show-dismissed',
      node: html`<${LinkButton} type="button" data-qa-act="show-dismissed" onClick=${() => act('show-dismissed')}>${tools.showDismissed ? 'Hide' : 'Show'} dismissed (${tools.dismissed})</${LinkButton}>`,
    },
  ].filter((tool) => !!tool);
  const toolLine =
    buttons.length > 0 &&
    html`<div class="ou-qtools">${buttons.map((tool, i) => html`<${Fragment} key=${tool.key}>${i > 0 && ' '}${tool.node}</${Fragment}>`)}</div>`;
  const undoLine =
    model.undo &&
    html`<div class="ou-qundo" role="status">${model.undo} <${LinkButton} type="button" data-qa-act="undo" onClick=${() => act('undo')}>Undo</${LinkButton}></div>`;
  return html`${toolLine}${undoLine}${model.rows.map((row) => rowView(deps, row))}`;
}

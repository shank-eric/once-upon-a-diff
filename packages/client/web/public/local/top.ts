// The header only asks the panel to run its own Send (panel/src/fixes/index.ts), so the request and the message are the same.
import { html, useState } from '/assets/preact.mjs';
import { useBusy } from '/assets/ui-kit/components/action-button.ts';
import { plural } from '/assets/terms/text.ts';
import { page, usage } from '/assets/local/page.ts';
import { setPref } from '/assets/local/actions.ts';
import { NotesList, toggleText } from '/assets/local/diff/notes.ts';
import { ApproveButton } from '/assets/local/ship/approve.ts';
import { SinceRead } from '/assets/local/since-read.ts';
import { PrButtons } from '/assets/local/ship/pull-request.ts';
import type { LocalStoryData } from '/assets/local/page.ts';
import type { LocalState } from '/assets/local/store.ts';
import type { DiffView, LocalStory } from '/assets/types.ts';

/** Its texts are single strings, and the browser test reads the line's first text node. */
const Range = (props: { local: LocalStory }) => {
  const { local } = props;
  const base = ` ${local.base_oid!.slice(0, 9)} → `;
  const head = ` ${local.head_oid!.slice(0, 9)}${local.branch ? ` · ${local.branch}` : ''}`;
  return html`${`${local.repo} · `}<code>${local.base}</code>${base}<code>${local.head}</code>${head}`;
};

/** "3 commits · 4 files +10 −2" */
const Size = (props: { local: LocalStory }) => {
  const { local } = props;
  const added = local.files.reduce((sum, file) => sum + file.stats.added, 0);
  const removed = local.files.reduce((sum, file) => sum + file.stats.removed, 0);
  return html`${plural(local.commits.length, 'commit')} · ${plural(local.files.length, 'file')} <span class="ou-local-plus">+${added}</span> <span class="ou-local-minus">−${removed}</span>`;
};

/** The diff below is still the commits it was told over; the old and new commit keep a restack from being mistaken for the same work. */
function Moved(props: { local: LocalStory }) {
  const { local } = props;
  const { moved } = local;
  if (!moved) {
    return null;
  }
  const parts = [
    moved.head_oid &&
      html`<code>${local.head}</code> ${local.head_oid!.slice(0, 9)} → ${moved.head_oid.slice(0, 9)}`,
    moved.base_oid &&
      html`<code>${local.base}</code> ${local.base_oid!.slice(0, 9)} → ${moved.base_oid.slice(0, 9)}`,
  ].filter(Boolean);
  const told = parts.map((part, i) => html`${i > 0 && ', '}${part}`);
  // a storyless review is followed by Review again, which re-pins it to the branch's tip
  const follow = local.storyless
    ? html`Click Review on its card on the board to see the new commits.`
    : html`Tell the story again (<code>once-upon local</code>) to follow it.`;
  return html`<div class="ou-local-moved" role="status">
    <strong>Branch moved since this story was told.</strong> This is still the diff of ${told}.
    ${follow}
  </div>`;
}

/** What the lapse note says each kind of change did to a commit. */
const LAPSE_KINDS = {
  added: 'added',
  dropped: 'dropped',
  edited: 'edited',
  reordered: 'moved',
} as const;

/** A commit whose message and patch both changed reads as one dropped and one added. */
function Lapsed(props: { local: LocalStory }) {
  const { lapse } = props.local;
  if (!lapse) {
    return null;
  }
  const lines = lapse.changes.map(
    (change) =>
      html`<li><code>${change.sha.slice(0, 9)}</code> ${LAPSE_KINDS[change.kind]}${change.was ? html` (was <code>${change.was.slice(0, 9)}</code>)` : ''}: ${change.subject}</li>`,
  );
  return html`<div class="ou-local-lapsed" role="status">
    <strong>Approval lapsed: the branch changed after you approved it.</strong> It is now at <code>${lapse.tip.slice(0, 9)}</code>.
    <ul>${lines}${lapse.more ? html`<li>and ${lapse.more} more</li>` : ''}</ul>
  </div>`;
}

const WS_TITLE =
  "Draw the diff with git diff -w, like GitHub's Hide whitespace. Remembered for every local story.";

/** Hide whitespace: off while the change is being saved, and back on when it has been (or failed). */
function WhitespaceToggle(props: { hide: boolean }) {
  const { busy, run } = useBusy();
  const change = (event: Event) => {
    const box = event.currentTarget as HTMLInputElement;
    return run('save', () => setPref({ hideWhitespace: box.checked }, 'Hide whitespace'));
  };
  return html`<label class="ou-local-ws" title=${WS_TITLE}><input type="checkbox" class="ou-local-ws-toggle" checked=${props.hide} disabled=${busy !== null} onChange=${change} /> Hide whitespace</label>`;
}

/** A draft note: not sent to a session yet, and not fixed. */
const draftCount = (story: LocalStoryData) =>
  story.local.notes.filter((note) => !note.sent && !note.fixed).length;

/** The header's Send button: "Send 2 notes", off when there are none, or when the panel that sends them is closed. */
function SendButton(props: { story: LocalStoryData; panelOpen: boolean }) {
  const drafts = draftCount(props.story);
  let off = '';
  if (!drafts) {
    off = 'No notes to send: add one by clicking a line number in the diff';
  } else if (!props.panelOpen) {
    off = 'Show the story to send: the panel sends the notes';
  }
  const title =
    off || 'Hands every draft note to a Claude session as one request. Same as Send in the panel.';
  return html`<button type="button" class="ou-local-send" disabled=${!!off} title=${title} onClick=${() => page.overlay?.sendFixes()}>${drafts ? `Send ${plural(drafts, 'note')}` : 'Send'}</button>`;
}

export function Top(props: { state: LocalState }) {
  const { state } = props;
  const story = state.story as LocalStoryData;
  const { local } = story;
  const [notesOpen, setNotesOpen] = useState(false);
  const split = local.diff_view === 'split';
  const view = (want: DiffView) => () => {
    if (want !== local.diff_view) {
      setPref({ diffView: want }, 'the diff view');
    }
  };
  return html`<header class="ou-local-top">
    <div class="ou-local-top-main">
      <h1>${story.title}</h1>
      <div class="ou-local-muted"><${Range} local=${local} /> · <${Size} local=${local} /></div>
      <${Moved} local=${local} />
      <${Lapsed} local=${local} />
    </div>
    <div class="ou-local-view" role="group" aria-label="Diff view"><button type="button" data-diff-view="unified" aria-pressed=${String(!split)} onClick=${view('unified')}>Unified</button><button type="button" data-diff-view="split" aria-pressed=${String(split)} onClick=${view('split')}>Split</button></div>
    <${WhitespaceToggle} hide=${local.hide_whitespace} />
    <button type="button" class="ou-local-notes-toggle" aria-expanded=${String(notesOpen)} onClick=${() => {
      usage.count('local.notes.toggle');
      setNotesOpen(!notesOpen);
    }}>${toggleText(local.notes)}</button>
    <span class="ou-local-send-holder"><${SendButton} story=${story} panelOpen=${state.panelOpen} /></span>
    <span class="ou-local-approve-holder"><${ApproveButton} story=${story} ship=${state.ship} /></span>
    <span class="ou-local-pr-holder"><${PrButtons} story=${story} ship=${state.ship} /></span>
  </header>
  <${SinceRead} version=${story.version} split=${split} />
  <${NotesList} notes=${local.notes} storyId=${story.id} open=${notesOpen} />`;
}

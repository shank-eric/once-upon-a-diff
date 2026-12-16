/*
 * The board's voice session, the first region drawn by Preact (ADR-14). The rest of the page is still strings that
 * board.ts puts in with innerHTML; this one is a component that board.ts draws as part of its own Preact render, with
 * the 3 s poll's `voice` as a prop. Preact diffs it, so a poll never replaces the grip (and its focus), the conversation
 * (and its scroll) or the Pause button, and what the panel remembers lives here, not in the page's module state.
 *
 * It is a tab on the right edge that opens a docked panel: repo and branch, status, context, agents, the conversation
 * (newest at the bottom) and Open in iTerm. While voice is paused or ended the panel is collapsed to its tab, and the tab
 * peeks it open without remembering. The panel's width is dragged (or arrowed) and remembered. The board's own element
 * (`root`) carries the classes and the width variable the stylesheet makes room with.
 */
import { html } from '/assets/preact.mjs';
import { remember } from '/assets/local/stored.ts';
import { ActionButton } from '/assets/ui-kit/components/action-button.ts';
import { ResizeGrip } from '/assets/ui-kit/components/resize-grip.ts';
import { ContextMeter } from '/assets/ui-kit/components/meter.ts';
import { SubagentList } from '/assets/ui-kit/components/subagents.ts';
import type { BoardVoice, BoardVoiceLine } from '/assets/types.ts';
import { statusLabel, useLiveLines } from '/assets/board/voice/live-lines.ts';
import {
  MIN_WIDTH,
  OPEN_KEY,
  clampWidth,
  gripKeysOf,
  nearBottom,
  usePanelDrag,
  usePanelEffects,
  usePanelState,
  useStickToBottom,
  widthSetters,
} from '/assets/board/voice/voice-hooks.ts';
import { repoName } from '/assets/terms/text.ts';

export { MIN_WIDTH, clampWidth, nearBottom };

const STATUS: Record<BoardVoice['status'], string> = {
  listening: 'Listening',
  speaking: 'Speaking',
  working: 'Working',
  paused: 'Paused',
  ended: 'Ended',
};

/** While voice is paused or ended the panel is collapsed to its tab. */
const isCollapsed = (voice: BoardVoice) => voice.status === 'paused' || voice.status === 'ended';

/**
 * A key for each conversation line that stays with it as the window slides (the bridge keeps the last 20): when it was
 * said and by whom, and a count for the rare repeat of both. Keyed by position, every new line past 20 would rewrite
 * every item's text and drop a text selection.
 */
export function lineKeys(lines: readonly BoardVoiceLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    // a spoken line is told by its id: its status changes under it, and the row updates in place
    const base = line.id ? `id-${line.id}` : `${line.at}-${line.who}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}#${count}` : base;
  });
}

const MicIcon = () =>
  html`<svg class="ou-board-voice-mic" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path fill="currentColor" d="M8 1a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 8 1Z"/>
    <path fill="currentColor" d="M3.5 7a.75.75 0 0 1 1.5 0 3 3 0 0 0 6 0 .75.75 0 0 1 1.5 0 4.5 4.5 0 0 1-3.75 4.44V14h1.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5h1.5v-2.56A4.5 4.5 0 0 1 3.5 7Z"/>
  </svg>`;

export type VoicePanelProps = {
  /** The poll's voice session, or null when voice is off (nothing is drawn). */
  voice: BoardVoice | null;
  /** The board's own element: it gets the has-voice and pushed classes and the width variable. */
  root: HTMLElement;
  /** Pauses (true) or resumes (false) the voice session, through the bridge. */
  pause: (paused: boolean) => Promise<unknown>;
  /** Called after Pause or Resume, to poll again. */
  onChanged: () => void | Promise<void>;
  /** The session's lines as of now, asked every second while the panel is shown (the board's own lines are the fallback). */
  fetchLines?: (session: string, signal: AbortSignal) => Promise<BoardVoiceLine[]>;
  /** Brings the voice session's iTerm tab to the front. */
  onFocus: (session: string) => Promise<void>;
  /** Counts the panel's tab being toggled, for the usage capture. */
  count: (name: 'board.voice.tab') => void;
};

/** One line of the conversation: who said it, the words and, for a spoken line not yet (or never) played, its status. */
function LineRow({ line }: { line: BoardVoiceLine }) {
  const label = statusLabel(line);
  return html`<li class=${`ou-board-voice-${line.who}`}><span class="ou-local-muted">${line.who === 'you' ? 'You' : 'Voice'}</span> ${line.text}${label ? html` <span class="ou-local-muted ou-board-voice-status-note">${label}</span>` : null}</li>`;
}

const agentsText = (voice: BoardVoice) =>
  [
    voice.agents.running && `${voice.agents.running} running`,
    voice.agents.waiting && `${voice.agents.waiting} waiting`,
    voice.agents.review && `${voice.agents.review} ready for review`,
  ]
    .filter(Boolean)
    .join(', ');

const resumeTitle = 'Resume voice (removes ~/.larmor/paused, as the menu bar does)';
const pauseTitle = 'Pause voice (the mic is released until you resume)';

/** Pause, or Resume while paused; none once voice has ended. The button is busy until the call is done, so a second click does not start another. */
function pauseButtonOf(voice: BoardVoice, pause: (paused: boolean) => Promise<void>) {
  if (voice.status === 'ended') {
    return null;
  }
  const paused = voice.status === 'paused';
  return html`<${ActionButton} class="ou-board-voice-pause" onClick=${() => pause(!paused)} title=${paused ? resumeTitle : pauseTitle}>${paused ? 'Resume' : 'Pause'}</${ActionButton}>`;
}

function conversation(parts: {
  voice: BoardVoice;
  keys: string[];
  linesRef: { current: HTMLElement | null };
  stick: { current: boolean };
}) {
  const { voice, keys, linesRef, stick } = parts;
  return voice.lines.length > 0
    ? html`<ol class="ou-board-voice-lines" aria-label="Conversation, newest last" ref=${linesRef} onScroll=${(
        event: Event,
      ) => {
        const list = event.currentTarget as HTMLElement;
        stick.current = nearBottom(list.scrollHeight, list.scrollTop, list.clientHeight);
      }}>${voice.lines.map((line, index) => html`<${LineRow} key=${keys[index]} line=${line} />`)}</ol>`
    : html`<p class="ou-local-muted ou-board-voice-none">Nothing said yet.</p>`;
}

function panelMode(voice: BoardVoice | null, peek: boolean, open: boolean) {
  const collapsed = !!voice && isCollapsed(voice);
  return { collapsed, shown: !!voice && (collapsed ? peek : open) };
}

const liveSession = (voice: BoardVoice | null, shown: boolean) =>
  shown && voice && voice.status !== 'ended' ? voice.session : null;

const whereText = (voice: BoardVoice) =>
  voice.repo ? `${repoName(voice.repo)}${voice.branch ? ` · ${voice.branch}` : ''}` : '';

const tabVerbOf = (shown: boolean, collapsed: boolean) => {
  if (shown) {
    return 'Close';
  }
  return collapsed ? 'Peek at' : 'Open';
};

function openPanel(parts: {
  voice: BoardVoice;
  keys: string[];
  state: ReturnType<typeof usePanelState>;
  drag: ReturnType<typeof usePanelDrag>;
  gripKeys: (event: KeyboardEvent) => void;
  toggle: () => void;
  pause: (paused: boolean) => Promise<void>;
  onFocus: (session: string) => Promise<void>;
}) {
  const { voice, keys, state, drag, gripKeys, toggle, pause, onFocus } = parts;
  const where = whereText(voice);
  const status = STATUS[voice.status];
  const agents = agentsText(voice);
  const focusTitle = voice.can_focus
    ? "Bring the voice session's iTerm tab to the front"
    : 'No iTerm tab is known for this session';
  return html`<div class="ou-board-voice-panel" id="ou-board-voice-panel" role="region" aria-label="Voice session panel" ref=${state.panel}>
      <${ResizeGrip} class="ou-board-voice-grip" gripRef=${state.grip} orientation="vertical" label="Resize the voice panel" min=${MIN_WIDTH}
        title="Drag to resize (or use the arrow keys)" drag=${drag.current} onKeyDown=${gripKeys} />
      <div class="ou-board-voice-head">
        <strong class="ou-board-voice-name" title=${voice.title}>${voice.name}</strong>
        <button type="button" class="ou-board-voice-close" onClick=${toggle} aria-label="Close the voice panel" title="Close">✕</button>
      </div>
      ${where ? html`<div class="ou-local-muted">${where}</div>` : null}
      <div class="ou-board-voice-facts">
        <span class="ou-board-voice-status"><span class="ou-board-voice-dot" aria-hidden="true"></span>${status}</span><${ContextMeter} context=${voice.context} />${pauseButtonOf(voice, pause)}
      </div>
      <div class="ou-local-muted">${agents ? `agents: ${agents}` : 'no agents running'}</div>
      ${voice.subagents && html`<${SubagentList} subagents=${voice.subagents} now=${Date.now()} />`}
      ${conversation({ voice, keys, linesRef: state.lines, stick: state.stick })}
      <${ActionButton} class="ou-board-focus" disabled=${!voice.can_focus} busyLabel="Switching…" onClick=${() => onFocus(voice.session)} title=${focusTitle}>Open in iTerm</${ActionButton}>
    </div>`;
}

export function VoicePanel(props: VoicePanelProps) {
  const { voice: polled, root, pause: askPause, onChanged, onFocus, count, fetchLines } = props;
  const state = usePanelState();
  const { open, setOpen, peek, setPeek } = state;

  const { collapsed, shown } = panelMode(polled, peek, open);
  // while shown and not over, the 1 s poll's lines replace the board's, so a queued line shows at once
  const live = useLiveLines(liveSession(polled, shown), fetchLines);
  const voice = polled && live ? { ...polled, lines: live } : polled;

  usePanelEffects({ root, hasVoice: !!voice, collapsed, shown, state });
  const keys = voice ? lineKeys(voice.lines) : [];
  useStickToBottom(shown, state, keys);
  const { resize, saveWidth } = widthSetters(state);
  const drag = usePanelDrag(shown, resize, saveWidth);

  if (!voice) {
    return null;
  }
  const toggle = () => {
    count('board.voice.tab');
    if (collapsed) {
      setPeek(!peek);
    } else {
      setOpen(!open);
      remember(OPEN_KEY, String(!open));
    }
  };
  const pause = async (paused: boolean) => {
    try {
      await askPause(paused);
    } catch (err) {
      alert(`Couldn't ${paused ? 'pause' : 'resume'} voice: ${(err as Error).message}`);
    }
    await onChanged();
  };
  const gripKeys = gripKeysOf(state, resize, saveWidth);
  const classes = `ou-board-voice ou-board-voice-${voice.status}${shown ? ' ou-board-voice-open' : ''}${collapsed ? ' ou-board-voice-collapsed' : ''}`;
  return html`<aside class=${classes} aria-label="Voice session">
    <button type="button" class="ou-board-voice-tab" onClick=${toggle} aria-expanded=${String(shown)} aria-controls="ou-board-voice-panel" title=${`${tabVerbOf(shown, collapsed)} the voice session: ${voice.name}`}>
      <${MicIcon} /><span class="ou-board-voice-dot" aria-hidden="true"></span><span class="ou-board-voice-word">${STATUS[voice.status]}</span>
    </button>
    ${shown ? openPanel({ voice, keys, state, drag, gripKeys, toggle, pause, onFocus }) : null}
  </aside>`;
}

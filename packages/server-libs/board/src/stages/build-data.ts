import { laneLabels } from '@once-upon-a-diff/terms/lane-key';
import type { BoardData } from '@once-upon-a-diff/contracts/types';
import { listenersLane } from '../listeners/board-view.ts';
import { listenCandidates } from '../sessions/listening.ts';
import type { CardsMade } from './build-cards.ts';
import type { Gathered } from './build-gather.ts';
import type { Sections } from './build-sections.ts';
import { standingHelpers } from './helpers.ts';
import { groupLanes } from './lanes.ts';
import { linkMergedStories } from './cards.ts';
import { blankStrip, voiceOf } from './strips.ts';
import type { BuildContext } from './types.ts';

// lanes: one per repo, the cards grouped by the page into columns; the labels are the board's one
// answer, the short name unless two lanes share it (the Worktrees lane's rows carry theirs)
function labelLanes(
  { cards, editing }: CardsMade,
  { placed }: Gathered,
  { worktrees }: Sections,
): Map<string, string> {
  const labels = laneLabels([
    ...cards.map((card) => card.lane),
    ...placed.blankViews.map((one) => one.lane),
    ...editing.editors.map((editor) => editor.lane),
    ...(worktrees?.items ?? []).map((tree) => tree.lane),
  ]);
  for (const tree of worktrees?.items ?? []) {
    tree.lane_label = labels.get(tree.lane);
  }
  editing.relabel(labels);
  // an agent card launched by an editor says so, as the voice session's say "Voice session"
  for (const card of cards) {
    const editor = card.kind === 'agent' ? card.agents[0]?.editor : null;
    if (editor) {
      card.parent = `Editor · ${editor.label}`;
      // and "from" brings the editor's own registered session forward, not a tab matched by session-id prefix
      card.focus_session = editor.session;
      card.can_focus = editor.can_focus;
    }
  }
  return labels;
}

export function boardData(
  ctx: BuildContext,
  gathered: Gathered,
  made: CardsMade,
  sections: Sections,
): BoardData {
  const { nowMs } = ctx;
  const { liveFacts, standing, collected, facts, placed, lines } = gathered;
  const { listening, sessionViews, worktrees } = sections;
  const labels = labelLanes(made, gathered, sections);
  linkMergedStories(made.cards, collected.works);
  const lanes = groupLanes(made.cards, labels);
  return {
    at: ctx.now.toISOString(),
    status_source: liveFacts.picked.name,
    warning: liveFacts.picked.warning,
    voice: voiceOf(placed.pin, facts.voiceFiles, { agents: liveFacts.agents, nowMs, lines }),
    voice_start: facts.voiceStart,
    voice_paused: facts.voicePaused,
    editors: made.editing.editors,
    listeners: listenersLane(facts.waits, {
      ...listening,
      candidatesFor: (repo) => listenCandidates(repo, listening),
    }),
    helpers: standingHelpers(standing, liveFacts.live, sessionViews, nowMs),
    blank: blankStrip(placed.blankViews, labels),
    lanes,
    worktrees,
    usage: facts.statusLines.usage,
  };
}

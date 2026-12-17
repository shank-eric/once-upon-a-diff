import { formatTime } from '@once-upon-a-diff/foundation/settings';
import {
  COLUMN_LABELS,
  PHASE_ROWS,
  type cardPhase,
} from '@once-upon-a-diff/state/queues/backlog/phase';
import type { FileReadyFacts } from '@once-upon-a-diff/core/features/cards/ready-facts';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { stateWord } from '@once-upon-a-diff/state/records/agents/ledger';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import {
  displayStateOf,
  isOnHold,
  isSomeday,
} from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { Status } from './card-status.ts';

const TIME_NOTE =
  'Not read here, so the page may still differ: a PR asking something of you (Back to you), your sessions, an Error from a session, and a branch that moved past the reviewed commit (Working).';

type Phase = ReturnType<typeof cardPhase>;

function stateLine(item: BacklogItem): string {
  const where = [item.repo, item.branch].filter(Boolean).join(' ');
  const marks = [isOnHold(item) && 'on hold', isSomeday(item) && 'someday'].filter(Boolean);
  const state = displayStateOf(item);
  const why = isOnHold(item) && item.hold_reason ? `: ${item.hold_reason}` : '';
  return `state: ${state}${marks.length ? ` (${marks.join(', ')}${why})` : ''}${where ? `  ${where}` : ''}`;
}

/** The stored record's own facts, none when the card is only its runs. */
function recordLines(stored: BacklogItem | undefined): string[] {
  if (!stored) {
    return [];
  }
  const facts = [
    stored.worktree && `worktree ${stored.worktree}`,
    stored.pr && `pr #${stored.pr}`,
    stored.story && `story ${stored.story}`,
    stored.session && `session ${stored.session}`,
  ]
    .filter(Boolean)
    .map((fact) => `, ${fact}`);
  return [`record: source ${stored.source}${facts.join('')}`];
}

/** What the files say of the card's PR and push, with how old GitHub's answer is: the facts the Ready columns turn on. */
function readyLines(ready: FileReadyFacts | undefined): string[] {
  if (!ready) {
    return [];
  }
  const { facts, prNumber, answeredAt, unpushed, merged } = ready;
  const pr = {
    open: `PR #${prNumber ?? '?'} is open`,
    none: 'GitHub said no PR',
    unknown: 'no PR answer from GitHub yet (unknown)',
  }[facts.pr];
  const prText = merged ? `PR #${prNumber ?? '?'} is merged` : pr;
  let push = 'unpushed commits not known';
  if (unpushed !== null) {
    push = unpushed === 0 ? 'pushed' : `${unpushed} unpushed`;
  }
  const age = answeredAt ? `, GitHub answered ${formatAge(answeredAt)} ago` : '';
  return [
    `facts: ${prText}${age}; ${push} (github-answers.json and git, as of the bridge's last answer)`,
  ];
}

const formatAge = (answered: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - answered) / 60000));
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
};

function columnHeadline(
  phase: Phase,
  board: NonNullable<Status['board']>,
  item: BacklogItem,
): string {
  const why = [
    board.detail,
    board.column === 'hold' &&
      isOnHold(item) &&
      `held${item.hold_reason ? `: ${item.hold_reason}` : ''}`,
  ].filter(Boolean);
  return `column: ${COLUMN_LABELS[board.column]} (the board's)${why.length ? `: ${why.join('; ')}` : ''}${phase?.tried ? ' (tried: sent back by a failed or stopped run)' : ''}`;
}

/** The column the board shows, the rule row that decided the runs' part, and the reason for a hold or a wait. */
function columnLines(phase: Phase, board: Status['board'], item: BacklogItem): string[] {
  if (phase === undefined && !board) {
    return [
      'column: not known from the files (no run decides it: a dropped card is on no column, and a started one is shown on the work card it rides on)',
    ];
  }
  if (phase === null || !board) {
    return ['column: off the board (past its Done hour)'];
  }
  const lines = [columnHeadline(phase, board, item)];
  if (!phase) {
    return [...lines, 'rule: no run decides it: the card keeps its own state'];
  }
  if (phase.column !== board.column) {
    lines.push(`runs say: ${COLUMN_LABELS[phase.column]}`);
  }
  if (phase.findings) {
    lines.push(`findings: ${phase.findings}`);
  }
  return [
    ...lines,
    `rule: ${phase.row} ${PHASE_ROWS[phase.row]} (state/src/queues/backlog/phase/index.ts, ADR-25)`,
  ];
}

function runLine(home: string, run: LedgerAgent): string {
  const ended = run.ended ? `\tended ${formatTime(run.ended.toISOString(), home)}` : '';
  return `  ${agentKey(run)}\t${run.kind}\t${stateWord(run)}${ended}`;
}

export function statusText(
  home: string,
  { item, stored, runs, archivedRuns, archivedCard, phase, shipsAfter, ready, board }: Status,
): string {
  return [
    `${item.id}  ${item.title}`,
    stateLine(item),
    ...(archivedCard
      ? ['archived: the card left backlog.jsonl (once-upon compact); the board does not show it']
      : recordLines(stored)),
    runs.length ? 'runs, oldest first:' : 'runs: none',
    ...runs.map((run) => runLine(home, run)),
    ...(archivedRuns.length
      ? ['archived runs (once-upon compact moved them out of agents.jsonl):']
      : []),
    ...archivedRuns.map((run) => runLine(home, run)),
    ...(archivedCard ? [] : columnLines(phase, board, item)),
    ...readyLines(ready),
    ...(phase?.row === '5a'
      ? [
          'held for its base: an approving PR review on the base is not read here (the board shows it)',
        ]
      : []),
    ...(shipsAfter
      ? [
          `released for review: ships after "${shipsAfter}" lands (its base is approved; only shipping waits)`,
        ]
      : []),
    TIME_NOTE,
  ].join('\n');
}

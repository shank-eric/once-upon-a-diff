import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { planBacklogLines } from '@once-upon-a-diff/state/queues/backlog/compact';
import {
  isRecordRun,
  isUnclaimed,
  runsNaming,
} from '@once-upon-a-diff/state/queues/backlog/cards/record';
import { closedAtMs, isClosed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import { Inbox } from '@once-upon-a-diff/state/queues/requests/inbox';
import { compactInboxText } from '@once-upon-a-diff/state/queues/requests/inbox-compact';
import { agentsFile, readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { foldAgentEvents, parseAgentEvents } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { planAgentLines } from '@once-upon-a-diff/state/records/agents/compact';
import { isOpenRunState } from '@once-upon-a-diff/terms/run-states';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { branchSettled, storySettled } from '../../features/cards/branch-settled.ts';
import { agentsDiffer, cardsDiffer, linesOf, textOf } from './compact-lines.ts';
import { compactOne, type CompactRun } from './compact-one.ts';

export interface Retention {
  foldCutoff: number;
  cutoff: number;
  cardCutoff: number;
  doneCutoff: number;
  liveSessions: string[] | null;
  checkoutOf: (repo: string | null | undefined) => string | null;
}

const refused = (run: CompactRun, name: string) =>
  run.report.push(`${name} left alone: its runs or cards would not read the same after compacting`);

const isOnlyRecord = (item: BacklogItem, runs: LedgerAgent[] = []): boolean =>
  item.source === 'agent' &&
  isUnclaimed(item) &&
  runs.length > 0 &&
  runs.every((run) => !isOpenRunState(run.state) && isRecordRun(run));

function cardStates(home: string, cutoff: number): Map<string, 'closed' | 'open'> {
  const { agents, editors } = readAgents(home);
  const naming = runsNaming([...agents, ...editors]);
  return new Map(
    new BacklogStore(home).items().map((item) => {
      const closedAt = closedAtMs(item);
      // a card closed after the cutoff keeps its runs, as an open card does
      const closed = isClosed(item) ? closedAt <= cutoff : isOnlyRecord(item, naming.get(item.id));
      return [item.id, closed ? 'closed' : 'open'] as const;
    }),
  );
}

export function compactAgents(run: CompactRun, retention: Retention): string[] | null {
  const cards = cardStates(run.home, retention.cutoff);
  let kept: string[] | null = null;
  compactOne(run, {
    file: agentsFile(run.home),
    name: 'agents.jsonl',
    store: 'agents',
    plan: (whole) => {
      const lines = linesOf(whole);
      const plan = planAgentLines(
        lines,
        retention.cutoff,
        (card) => cards.get(card),
        retention.foldCutoff,
      );
      if (plan.kept.length === lines.length) {
        return null;
      }
      if (agentsDiffer(lines, plan.kept)) {
        refused(run, 'agents.jsonl');
        return null;
      }
      kept = plan.kept;
      return { text: textOf(plan.kept), archived: plan.archived };
    },
  });
  return kept;
}

const cardsOf = (run: LedgerAgent): string[] =>
  [run.card, run.result?.card].filter((card): card is string => !!card);

/** The cards the retained runs name (read after agents.jsonl was compacted): a card a run is on stays, whatever its age. */
export function cardsNamedByRuns(
  home: string,
  keptAgents: string[] | null,
  dryRun: boolean,
): { named: Set<string>; openRuns: Set<string> } {
  const { agents, editors } =
    dryRun && keptAgents
      ? { agents: foldAgentEvents(parseAgentEvents(keptAgents.join('\n'))), editors: [] }
      : readAgents(home);
  const runs = [...agents, ...editors];
  const named = new Set(
    runs.flatMap((one) => [...cardsOf(one), ...(one.earlier ?? []).flatMap(cardsOf)]),
  );
  const openRuns = new Set(runs.filter((one) => isOpenRunState(one.state)).flatMap(cardsOf));
  return { named, openRuns };
}

export function compactBacklog(
  run: CompactRun,
  retention: Retention,
  runs: { named: Set<string>; openRuns: Set<string> },
): void {
  const { named, openRuns } = runs;
  const stories = new StoryStore({ home: run.home });
  const backlog = new BacklogStore(run.home);
  compactOne(run, {
    file: backlog.file,
    name: 'backlog.jsonl',
    store: 'backlog',
    plan: (whole) => {
      const lines = linesOf(whole);
      const plan = planBacklogLines(lines, {
        cutoffMs: retention.cardCutoff,
        named: (id) => named.has(id),
        live: (session) =>
          retention.liveSessions === null || retention.liveSessions.includes(session),
        listed: {
          cutoffMs: retention.doneCutoff,
          // a finished run that still names the card must go first (the agents pass keeps a run whose card is not stored for good)
          openRun: (id) => named.has(id) || openRuns.has(id),
          settled: (item) =>
            branchSettled(item, retention.checkoutOf) && storySettled(item, stories),
        },
      });
      if (plan.kept.length === lines.length) {
        return null;
      }
      if (cardsDiffer(lines, plan.kept)) {
        refused(run, 'backlog.jsonl');
        return null;
      }
      return { text: textOf(plan.kept), archived: plan.archived };
    },
  });
}

export function compactInbox(run: CompactRun): void {
  const inbox = new Inbox(run.home);
  let move = (offset: number) => offset;
  compactOne(run, {
    file: inbox.file,
    name: 'inbox.jsonl',
    store: null,
    plan: (whole) => {
      const plan = compactInboxText(whole);
      move = plan.remap;
      return plan.removed ? plan.text : null;
    },
    swap: { beforeSwap: () => inbox.moveCursors((offset) => move(offset)) },
  });
}

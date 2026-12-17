/** The first stages of a build: every file read at once, the live sessions, the works and where each session goes. */
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import type { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { loadInputs } from './inputs.ts';
import type { BoardVoice } from '@once-upon-a-diff/contracts/types';
import { isListed } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import type { CardFacts } from './cards.ts';
import type { StageClock } from './clock.ts';
import { isStandingHelper } from './helpers.ts';
import { placeSessions } from './place-sessions.ts';
import { readLive, readSessionFacts, type SeenSession } from './sessions.ts';
import type { BuildContext } from './types.ts';
import { collectWorks } from './works.ts';

/** What the Board keeps between builds and hands to one. */
export interface BoardState {
  /** when each session entered its status, since the registry's time is for its own */
  seen: Map<string, SeenSession>;
  /** where each open run's subagent transcript last changed (dead-runs.ts) */
  liveness: SubagentLiveness;
  listenerSessions: Map<string, string>;
  backlog: BacklogStore;
  /** work out what the card keeper is to write (`BuiltBoard.learned`); left off, it is nothing */
  learn?: boolean;
}

/** The live read without the hook rows the subagent hooks opened (subagents.ts shows those as light rows). */
function withoutHookRows<T extends { agents: { hookRow?: boolean }[] }>(live: T): T {
  return { ...live, agents: live.agents.filter((agent) => !agent.hookRow) };
}

type LiveRead = Awaited<ReturnType<typeof readLive>>;

export interface Gathered {
  inputs: ReturnType<typeof loadInputs>;
  read: LiveRead;
  standing: LiveRead['agents'];
  liveFacts: LiveRead;
  storedCards: BacklogItem[];
  backlogItems: BacklogItem[];
  collected: ReturnType<typeof collectWorks>;
  cardFacts: CardFacts;
  facts: Awaited<ReturnType<typeof readSessionFacts>>;
  placed: ReturnType<typeof placeSessions>;
  lines: BoardVoice['lines'];
}

export async function gatherBoard(
  ctx: BuildContext,
  state: BoardState,
  clock: StageClock,
): Promise<Gathered> {
  const { nowMs, settings } = ctx;
  // every file the build reads at once, before any stage (inputs.ts): the stages below take this data
  const inputs = loadInputs(
    ctx.home,
    nowMs,
    settings.worktrees ? ctx.facts.scan.read().items : [],
    () => clock.mark('unreadAnswers'),
  );
  const { unreadById, trees } = inputs;
  clock.mark('loadInputs');
  // a row the subagent hooks opened for an unregistered subagent is no run, card or registered agent here: its light row (subagents.ts) is its one place
  const read = withoutHookRows(await readLive(ctx, state.liveness, inputs.registered));
  clock.mark('readLive');
  // a standing helper is no card, no running work and no owner of a backlog card: it is held out of every stage's agents
  // and has its row only (helpers.ts)
  const standing = read.agents.filter(isStandingHelper);
  const liveFacts = { ...read, agents: read.agents.filter((agent) => !isStandingHelper(agent)) };
  // `storedCards` is every stored card (an agent's, a session's, a PR's, a story's too): the board joins runs, sessions and works
  // to them. `backlogItems` is the listed ones, the cards a person added: what the Backlog column and the stages that act on a
  // person's card read
  const storedCards = state.backlog.items();
  const backlogItems = storedCards.filter(isListed);
  const collected = collectWorks(ctx, storedCards);
  clock.mark('collectWorks');
  const cardFacts: CardFacts = {
    unreadById,
    localCheckouts: collected.localCheckouts,
    localById: new Map(collected.localStoryList.map((story) => [story.id, story])),
    trees,
  };
  const facts = await readSessionFacts(ctx, liveFacts, {
    listenerSessions: state.listenerSessions,
  });
  clock.mark('readSessionFacts');
  // the Backlog's items: a card shows the agents whose runs name it, so those agents have no card of their own
  const placed = placeSessions({
    ctx,
    live: liveFacts,
    facts,
    works: collected.works,
    seen: state.seen,
    items: storedCards,
  });
  clock.mark('placeSessions');
  // the pinned voice session's last lines, from voice_ctl: asked only when the strip is shown
  const lines = placed.pin ? ctx.facts.sessions.voiceLines : [];
  return {
    inputs,
    read,
    standing,
    liveFacts,
    storedCards,
    backlogItems,
    collected,
    cardFacts,
    facts,
    placed,
    lines,
  };
}

import { addBacklogCards, readBacklogLinks } from './backlog.ts';
import type { CardsMade } from './build-cards.ts';
import type { Gathered } from './build-gather.ts';
import type { StageClock } from './clock.ts';
import { markListening } from './listeners.ts';
import type { BuildContext } from './types.ts';
import { worktreeSection } from './worktrees.ts';

export interface Sections {
  listening: ReturnType<typeof markListening>['listening'];
  sessionViews: ReturnType<typeof markListening>['sessionViews'];
  links: Awaited<ReturnType<typeof readBacklogLinks>>;
  worktrees: ReturnType<typeof worktreeSection> | null;
}

export async function addSections(
  ctx: BuildContext,
  gathered: Gathered,
  { cards, views, homes }: CardsMade,
  clock: StageClock,
): Promise<Sections> {
  const { settings, nowMs } = ctx;
  const { liveFacts, storedCards, backlogItems, collected, cardFacts, facts, placed, inputs } =
    gathered;
  const { live, agents } = liveFacts;
  const { waits, parents, sessionByPid, quiet } = facts;
  const { quietViews, blankViews, repoBySession } = placed;
  const { trees } = inputs;
  const { listening, sessionViews } = markListening(ctx, cards, {
    waits,
    parents,
    sessionByPid,
    quietViews,
    busyListeners: new Set([...quiet].filter(([, busy]) => busy).map(([id]) => id)),
    blankViews,
    editorViews: placed.editorViews,
    pin: placed.pin,
    repoBySession,
    trees,
  });
  clock.mark('markListening');
  // the Backlog column: open items, and started ones are marked onto the work cards they became
  const links = await readBacklogLinks(ctx, {
    items: backlogItems,
    live,
    agents,
    works: collected.works,
    localCheckouts: cardFacts.localCheckouts,
    repoBySession,
    sessionViews,
    seenCheckouts: inputs.seenCheckouts,
  });
  clock.mark('readBacklogLinks');
  cards.push(
    ...addBacklogCards({
      ctx,
      cards,
      backlogItems,
      links,
      facts: { trees },
      views,
      agents,
      homes,
    }),
  );
  clock.mark('addBacklogCards');
  const worktrees = settings.worktrees
    ? worktreeSection({
        scanner: ctx.facts.scan,
        seenCheckouts: inputs.seenCheckouts,
        review: ctx.facts.review,
        cards,
        live,
        sessionViews,
        agents,
        keepBranches: settings.keepBranches,
        nowMs,
        stored: storedCards,
        homes,
      })
    : null;
  clock.mark('worktreeSection');
  return { listening, sessionViews, links, worktrees };
}

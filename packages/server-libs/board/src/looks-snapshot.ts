import { aheadFresh, moveFresh, tipFresh } from './looks-types.ts';
import type { LooksSnapshot } from './looks-types.ts';

interface Kept {
  tips: Map<string, { at: number; tip: string | null; asking: boolean }>;
  aheads: Map<string, { at: number; count: number | null; diverged?: true }>;
  moves: Map<string, { at: number; moved: boolean | null; asking: boolean }>;
  lastMoved: Map<string, boolean>;
}

export function looksSnapshot(kept: Kept, now: number): LooksSnapshot {
  const freshKeys = <T>(map: Map<string, T>, fresh: (one: T) => boolean) =>
    new Set([...map].filter(([, one]) => fresh(one)).map(([key]) => key));
  const answers = <T>(map: Map<string, T>, pick: (one: T) => unknown) =>
    new Map([...map].map(([key, one]) => [key, pick(one)]));
  return {
    aheads: answers(kept.aheads, (one) => one.count) as LooksSnapshot['aheads'],
    diverged: new Set([...kept.aheads].filter(([, one]) => one.diverged).map(([key]) => key)),
    moves: answers(kept.moves, (one) => one.moved) as LooksSnapshot['moves'],
    lastMoved: new Map(kept.lastMoved),
    tips: answers(kept.tips, (one) => one.tip) as LooksSnapshot['tips'],
    fresh: {
      tips: freshKeys(kept.tips, (one) => tipFresh(one, now)),
      aheads: freshKeys(kept.aheads, (one) => aheadFresh(one, now)),
      moves: freshKeys(kept.moves, (one) => moveFresh(one, now)),
    },
  };
}

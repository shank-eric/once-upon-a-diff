/** Every git worktree on this Mac, kept by a background scanner; `judge` decides whether one may be cleaned up. */

// The code is in parse.ts, worktree-facts.ts, scanner.ts, verdict.ts and lookup.ts;
// this file keeps the one import path.
export * from './parse.ts';
export * from './stories.ts';
export * from './story-move.ts';
export * from './worktree-facts.ts';
export * from './scanner.ts';
export * from './verdict.ts';
export * from './lookup.ts';

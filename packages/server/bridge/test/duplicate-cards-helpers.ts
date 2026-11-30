/** Shared by duplicate-cards-adopt.test.ts and duplicate-cards-drop.test.ts: the CLI calls, the board and the ad-hoc author. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runCli, tmp, writeJson } from './helpers.ts';
import { Board, noPrWatcher } from '@once-upon-a-diff/board/board/index';
import { registrySource } from '@once-upon-a-diff/board/sessions/sources';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { Builds } from '@once-upon-a-diff/state/queues/requests/builds';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';

export const SID = 'abcdef01';
export const env = { CLAUDE_CODE_SESSION_ID: `${SID}-1111-4222-8333-444444444444` };
export const REPO = 'acme/widgets';

export const agent = (home: string, ...args: string[]) => runCli(home, ['agent', ...args], env);
export const backlog = (home: string, ...args: string[]) => runCli(home, ['backlog', ...args], env);
export const start = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  const [id, run, card] = done.stdout.trim().split(' ');
  return { id, run, card };
};
export const add = async (home: string, title: string, branch: string | null, repo = REPO) => {
  const done = await backlog(
    home,
    'add',
    title,
    '--note',
    `${title}: the note`,
    '--repo',
    repo,
    ...(branch ? ['--branch', branch] : []),
  );
  assert.equal(done.code, 0, done.stderr);
  return done.stdout.trim().split(' ')[0];
};
const boards: Board[] = [];
// a snapshot starts git looks in the background: each file waits them out (after(idleBoards)) so no child process or timer outlives it (the leak guard)
export const idleBoards = () => Promise.all(boards.map((one) => one.idle()));
export const boardOf = (home: string) => {
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: tmp('dup-sessions') });
  const board = new Board(home, new StoryStore({ home }), noPrWatcher, new Builds(home), {
    source: registrySource,
    now: () => new Date(),
    // no scan of the real worktrees (the agent's cwd seeds the scanner with this checkout's folder): under load it ran past the file's 60 s
    worktreeRun: async () => ({ code: 1, stdout: '', timedOut: false }),
  });
  boards.push(board);
  return board;
};
export const cardsOf = async (home: string): Promise<BoardCard[]> =>
  (await boardOf(home).snapshot()).lanes.flatMap((lane) => lane.cards);
/** The cards that are the backlog card, or carry it as `from_backlog`. */
export const mine = (cards: BoardCard[], id: string) =>
  cards.filter(
    (card) => card.backlog?.id === id || card.from_backlog?.some((one) => one.id === id),
  );
export const names = (card: BoardCard) => card.agents.map((one) => one.name).sort();
export const rows = (home: string) =>
  readFileSync(path.join(home, 'backlog.jsonl'), 'utf8').trim().split('\n');

/** An ad-hoc author that built on `branch`, and its critic, on one implicit card. */
export async function adhoc(
  home: string,
  branch: string,
  author = 'ou-dup',
  critic = 'review-dup',
) {
  const built = await start(
    home,
    author,
    '--role',
    'author',
    '--repo',
    REPO,
    '--branch',
    branch,
    '--task',
    'build it',
  );
  assert.equal((await agent(home, 'finish', author, '--commit', 'abc1234')).code, 0);
  const review = await agent(
    home,
    'start',
    critic,
    '--role',
    'critic',
    '--card',
    built.card,
    '--task',
    'review',
  );
  assert.equal(review.code, 0, review.stderr);
  return built.card;
}

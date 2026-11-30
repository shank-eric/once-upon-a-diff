/** Shared by the implicit-cards-*.test.ts files: the CLI calls, the ledger and backlog rows, and the board's cards. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runCli, tmp, writeJson } from './helpers.ts';
import { stubBoard } from './board-stub.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { BoardCard } from '@once-upon-a-diff/contracts/types';

export const SID = 'abcdef01';
export const env = { CLAUDE_CODE_SESSION_ID: `${SID}-1111-4222-8333-444444444444` };
export const IMPLICIT = /^bl_[a-z0-9]{6,24}$/;
export const AUTHOR = ['--role', 'author', '--repo', 'acme/widgets'];

export const agent = (home: string, ...args: string[]) => runCli(home, ['agent', ...args], env);
export const backlog = (home: string, ...args: string[]) => runCli(home, ['backlog', ...args], env);
/** `agent start` as the CLI answers it: id, run and, for an implicit card, its id. */
export const start = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  const [id, run, card] = done.stdout.trim().split('\n')[0].split(' ');
  return { id, run, card };
};
export const cardOf = (home: string, name: string) =>
  new AgentRegistry(home)
    .events()
    .filter((one) => one.op === 'start' && one.name === name)
    .map((one) => one.card);

/** The rows of backlog.jsonl, as written. */
export const rowsOf = (home: string): Array<Record<string, unknown>> => {
  const file = path.join(home, 'backlog.jsonl');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : [];
};

export const cardsOf = async (home: string): Promise<BoardCard[]> => {
  const sessions = tmp('implicit-live');
  writeJson(path.join(home, 'config.json'), { board_sessions_dir: sessions });
  const data = await stubBoard(home, () => new Date()).snapshot();
  return data.lanes.flatMap((lane) => lane.cards);
};

export const names = (cards: BoardCard[]) =>
  cards.flatMap((card) => card.agents.map((one) => one.name));

/** `agent start` raw: the whole answer, so a test can read the `joined` line. */
export const startOut = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  return done.stdout.trim().split('\n');
};

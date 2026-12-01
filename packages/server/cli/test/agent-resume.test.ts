/**
 * `agent start NAME --resume`: a resumed subagent comes back to its own finished run's card as a new run, instead of making
 * a new name (and so a new card). The plain same-name restart already carries the card; --resume makes it explicit, needs
 * no task, and refuses a landed or dropped card where a restart would mint another.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp } from './helpers.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

const SID = 'abcdef01';
const env = { CLAUDE_CODE_SESSION_ID: `${SID}-1111-4222-8333-444444444444` };
const agent = (home: string, ...args: string[]) => runVerb(home, ['agent', ...args], env);
const backlog = (home: string, ...args: string[]) => runVerb(home, ['backlog', ...args], env);

const start = async (home: string, ...args: string[]) => {
  const done = await agent(home, 'start', ...args);
  assert.equal(done.code, 0, done.stderr);
  const [id, run, card] = done.stdout.trim().split('\n')[0].split(' ');
  return { id, run, card, stderr: done.stderr };
};
/** The cards stored in backlog.jsonl (its add rows). */
const cardsStored = (home: string): number => {
  const file = path.join(home, 'backlog.jsonl');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => JSON.parse(line).op === 'add').length
    : 0;
};
const runsOf = (home: string, name: string) =>
  new AgentRegistry(home).events().filter((one) => one.op === 'start' && one.name === name);

test('a finished run restarted with --resume keeps its card, gets a new run id, and needs no task', async () => {
  const home = tmp('resume-keeps');
  const first = await start(home, 'pilot-thread', '--role', 'research', '--task', 'look at it');
  assert.equal((await agent(home, 'finish', 'pilot-thread')).code, 0);
  const again = await start(home, 'pilot-thread', '--resume');
  assert.equal(again.card, first.card, 'same card');
  assert.notEqual(again.run, first.run, 'a new run');
  assert.equal(again.stderr, '', 'no related-run hint: it is the same thread');
  const starts = runsOf(home, 'pilot-thread');
  assert.equal(starts.length, 2);
  assert.equal(starts[1].task, 'look at it', 'the earlier task carries');
  assert.equal(starts[1].role, 'research', 'the earlier role carries');
  // the resumed run is open and finishes as a run of its own
  assert.equal((await agent(home, 'beat', 'pilot-thread', '1/2', 'again')).code, 0);
  assert.equal((await agent(home, 'finish', 'pilot-thread')).code, 0);
  // one card, not a second one for the second pass
  assert.equal(cardsStored(home), 1);
});

test('--resume with no earlier run of the name in this session is refused', async () => {
  const home = tmp('resume-none');
  const none = await agent(home, 'start', 'never-ran', '--resume');
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /no earlier run of never-ran .* to resume/);
  await start(home, 'someone-else', '--kind', 'helper', '--task', 'x', '--sid', 'ffff0000');
  const other = await agent(home, 'start', 'someone-else', '--resume');
  assert.match(
    other.stderr,
    /no earlier run of someone-else/,
    'another session’s run is not found',
  );
  assert.equal(cardsStored(home), 1, 'no card was stored for the refused resume');
});

test('--resume on a dropped card is refused, says why, and writes no card or run', async () => {
  const home = tmp('resume-dropped');
  const first = await start(home, 'ended-thread', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'ended-thread')).code, 0);
  assert.equal((await backlog(home, 'drop', first.card)).code, 0);
  const again = await agent(home, 'start', 'ended-thread', '--resume');
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, new RegExp(`${first.card} is dropped`));
  assert.match(again.stderr, /--resume does not make another card/);
  assert.equal(runsOf(home, 'ended-thread').length, 1, 'no second run');
  assert.equal(cardsStored(home), 1, 'no card was minted for it');
});

test('--resume on a landed card is refused the same way', async () => {
  const home = tmp('resume-landed');
  const first = await start(home, 'landed-thread', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'landed-thread')).code, 0);
  assert.equal((await backlog(home, 'adopt', first.card)).code, 0);
  const done = await backlog(home, 'done', first.card, '--sha', 'abc1234');
  assert.equal(done.code, 0, done.stderr);
  const again = await agent(home, 'start', 'landed-thread', '--resume');
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, new RegExp(`${first.card} is landed`));
  assert.equal(runsOf(home, 'landed-thread').length, 1, 'no second run');
  assert.equal(cardsStored(home), 1, 'no card was minted for it');
});

test('--resume is refused with --self, and with --new-card', async () => {
  const home = tmp('resume-self');
  const self = await agent(
    home,
    'start',
    '--self',
    '--role',
    'research',
    '--resume',
    '--task',
    'x',
  );
  assert.notEqual(self.code, 0);
  assert.match(self.stderr, /--resume is for a named agent/);
  await start(home, 'a-helper', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'a-helper')).code, 0);
  const fresh = await agent(home, 'start', 'a-helper', '--resume', '--new-card');
  assert.notEqual(fresh.code, 0);
  assert.match(fresh.stderr, /--new-card is not taken/);
});

test('a finish or a beat after the run is over points at --resume', async () => {
  const home = tmp('resume-hints');
  await start(home, 'done-thread', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'done-thread')).code, 0);
  const finish = await agent(home, 'finish', 'done-thread');
  assert.notEqual(finish.code, 0);
  assert.match(finish.stderr, /agent start done-thread --resume/);
  const state = await agent(home, 'state', 'done-thread', '--state', 'running');
  assert.notEqual(state.code, 0);
  assert.match(state.stderr, /agent start done-thread --resume/);
});

test('a second no-card start on another repo still names the earlier card, and its repo', async () => {
  const home = tmp('resume-cross-repo');
  const first = await start(
    home,
    'pilot-a',
    '--kind',
    'research',
    '--repo',
    'acme/config',
    '--task',
    'one',
  );
  const second = await agent(
    home,
    'start',
    'pilot-b',
    '--kind',
    'research',
    '--repo',
    'acme/notes',
    '--task',
    'two',
  );
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stderr, new RegExp(`pilot-a \\(${first.card}, \\d+m ago, on acme/config\\)`));
  // backlog drop --into refuses two cards on different repos, so the hint must not offer it: only --card on a start
  assert.doesNotMatch(second.stderr, /backlog drop/);
  assert.match(second.stderr, new RegExp(`pass --card ${first.card} on the next start`));
});

test('a second no-card start on the same repo still offers backlog drop --into', async () => {
  const home = tmp('resume-same-repo');
  const first = await start(
    home,
    'same-a',
    '--kind',
    'research',
    '--repo',
    'acme/x',
    '--task',
    '1',
  );
  const second = await agent(
    home,
    'start',
    'same-b',
    '--kind',
    'research',
    '--repo',
    'acme/x',
    '--task',
    '2',
  );
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stderr, new RegExp(`backlog drop \\S+ --into ${first.card}`));
});

test('--resume on a run that is still open is refused and leaves the run alone', async () => {
  const home = tmp('resume-open');
  await start(home, 'parked-thread', '--kind', 'helper', '--task', 'one');
  assert.equal(
    (await agent(home, 'state', 'parked-thread', '--state', 'waiting', '--outcome', 'q')).code,
    0,
  );
  const again = await agent(home, 'start', 'parked-thread', '--resume');
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, /agent state parked-thread --state running/);
  assert.equal(
    runsOf(home, 'parked-thread').length,
    1,
    'no second run: the parked one is not ended',
  );
  // the way it names keeps the same run
  assert.equal((await agent(home, 'state', 'parked-thread', '--state', 'running')).code, 0);
});

test('the --resume hint shows only for a finished run of the caller’s own session', async () => {
  const home = tmp('resume-hint-session');
  await start(home, 'own-thread', '--kind', 'helper', '--task', 'one');
  assert.equal((await agent(home, 'finish', 'own-thread')).code, 0);
  const other = await runVerb(home, ['agent', 'state', 'own-thread', '--state', 'running'], {
    CLAUDE_CODE_SESSION_ID: 'ffff0000-1111-4222-8333-444444444444',
  });
  assert.notEqual(other.code, 0);
  assert.doesNotMatch(other.stderr, /--resume/, 'another session’s run cannot be resumed');
});

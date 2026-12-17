/**
 * The ADR-25 flip: a run's `card` is the only link between a card and its runs. A run on a card takes its repo and branch from the
 * card (the flags that say otherwise are refused), an author names its card or a branch to make its own, a
 * lane tag is read by nothing, and the claim-to-run guessing is gone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runCli, tmp } from './helpers.ts';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import * as claims from '@once-upon-a-diff/state/queues/backlog/claims';
import * as slots from '@once-upon-a-diff/state/queues/backlog/slots';
import * as phase from '@once-upon-a-diff/state/queues/backlog/phase';
import * as backlogQueue from '@once-upon-a-diff/state/queues/backlog/index';
import * as laneKey from '@once-upon-a-diff/terms/lane-key';

const SID = 'abcdef01';
const env = { CLAUDE_CODE_SESSION_ID: `${SID}-1111-4222-8333-444444444444` };
const agent = (home: string, ...args: string[]) => runCli(home, ['agent', ...args], env);

/** A started card (repo and branch). */
function card(home: string, branch: string | null) {
  const store = new BacklogStore(home);
  const item = store.add({ title: 'A job', repo: 'acme/widgets' });
  if (branch) {
    store.start(item.id, { branch, repo: 'acme/widgets' });
  }
  return item.id;
}

test('a bare --kind beside --card is refused', async () => {
  const home = tmp('flip-bare-kind');
  const id = card(home, 'feat/x');
  const bare = await agent(
    home,
    'start',
    'ou-a',
    '--card',
    id,
    '--role',
    'author',
    '--kind',
    '--task',
    'b',
  );
  assert.notEqual(bare.code, 0);
  assert.match(bare.stderr, /--kind is not taken with --card/);
});

test('--lane is ignored with a warning when no card is named, and nothing reads it', async () => {
  const home = tmp('flip-lane');
  const done = await agent(
    home,
    'start',
    'a-helper',
    '--kind',
    'helper',
    '--lane',
    'x',
    '--task',
    't',
  );
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stderr, /--lane is ignored/);
  const start = new AgentRegistry(home).events().find((one) => one.op === 'start');
  assert.equal('lane' in (start ?? {}), false, 'a lane tag is not written');
});

test('what the flip deleted is gone: the claim-to-run helpers, the claim readers, the lane resolver and the critic-hold guess', () => {
  const gone = [
    'claimedRun',
    'claimedAgents',
    'holdingRun',
    'criticHold',
    'claimedAgent',
    'agentColumn',
    'heldKeys',
    'resolveLane',
    'repoLanes',
    'liveClaim',
    'CLAIM_GRACE_HOURS',
    'claimSessionOf',
    'claimHint',
  ];
  for (const mod of [claims, phase, backlogQueue, slots, laneKey]) {
    for (const name of gone) {
      assert.equal(name in mod, false, `${name} is still exported`);
    }
  }
});

test('the relayed fix and approval text starts a new run with --card and no --branch', () => {
  const text = readFileSync(
    path.join(import.meta.dirname, 'fixtures/wait-golden/relay.txt'),
    'utf8',
  );
  const starts = text.match(/agent start [^\n.]*(?:--card <your card>)/g) ?? [];
  assert.ok(starts.length >= 2, 'the relay text names the start step');
  for (const line of starts) {
    assert.equal(line.includes('--branch'), false, line);
  }
});

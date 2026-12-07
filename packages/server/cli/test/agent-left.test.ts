/**
 * `agent left NAME`: a done critic's findings were left for the reader as 'Agent review:' comments. It writes one `left` row, no
 * ledger line. Only a done critic run with findings can be marked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runVerb, tmp, writeJson } from './helpers.ts';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';

const SID = 'abcdef01';

function world() {
  const home = tmp('left-home');
  const ledger = path.join(tmp('left-notes'), 'ledger.md');
  writeFileSync(ledger, '');
  writeJson(path.join(home, 'config.json'), { board_ledger_file: ledger });
  const registry = new AgentRegistry(home, { ledger, progress: null });
  const left = (...args: string[]) => runVerb(home, ['agent', 'left', ...args]);
  const lefts = () => registry.events().filter((one) => one.op === 'left');
  return { ledger, registry, left, lefts };
}

test('left marks a done critic with findings: one left row, no ledger line, and a second call changes nothing', async () => {
  const { registry, left, lefts, ledger } = world();
  registry.start({ name: 'ou-crit', sid: SID, kind: 'critic', task: 'x' });
  registry.finish('ou-crit', { sid: SID, state: 'done', findings: 2 });
  const ledgerBefore = readFileSync(ledger, 'utf8');
  const out = await left('ou-crit');
  assert.equal(out.code, 0, out.stderr);
  assert.equal(lefts().length, 1);
  assert.equal(readFileSync(ledger, 'utf8'), ledgerBefore);
  assert.ok(registry.agents()[0].leftForReader);
  const again = await left('ou-crit');
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /already/);
  assert.equal(lefts().length, 1);
});

test('left refuses a run that is not a done critic with findings, and an unknown name', async () => {
  const { registry, left, lefts } = world();
  registry.start({ name: 'ou-running', sid: SID, kind: 'critic', task: 'x' });
  registry.start({ name: 'ou-clean', sid: SID, kind: 'critic', task: 'x' });
  registry.finish('ou-clean', { sid: SID, state: 'done', findings: 0 });
  registry.start({ name: 'ou-author', sid: SID, kind: 'author', task: 'x' });
  registry.finish('ou-author', { sid: SID, state: 'done' });
  const wants: Array<[string, RegExp]> = [
    ['ou-running', /done critic/],
    ['ou-clean', /no findings/],
    ['ou-author', /not a critic/],
    ['ou-ghost', /no run/],
  ];
  for (const [name, why] of wants) {
    const out = await left(name);
    assert.notEqual(out.code, 0, name);
    assert.match(out.stderr, why, name);
  }
  assert.equal(lefts().length, 0);
});

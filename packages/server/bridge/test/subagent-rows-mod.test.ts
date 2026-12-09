/** The subagent-rows mod (extras/mods/subagent-rows): the pure rows, ported from the Python extra's cases, and its wiring against a fake mod API. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPEN_STATES, END_STATES } from '@once-upon-a-diff/contracts/files/agent-states';
import { ledgerLine } from '@once-upon-a-diff/state/records/agents/events';
import type { LedgerAgent } from '@once-upon-a-diff/state/records/agents/ledger';
import { ROOT } from './script-helpers.ts';

const MOD = path.join(ROOT, 'extras/mods/subagent-rows');
const load = (file: string) => import(pathToFileURL(path.join(MOD, 'hooks', file)).href);
const rows = await load('rows.ts');
const glue = await load('register.ts');
const models = await load('models.ts');

const clockAt = (hour: number, minute: number) => new Date(2026, 10, 11, hour, minute, 0).getTime();
const NOW = clockAt(14, 0);

const beatsOf = (text: string) => rows.parseBeats(text);
const bodyFor = (row: Record<string, unknown>, progress: string, ledger = '', sid8?: string) => {
  const beat = rows.newestBeatFor(row, beatsOf(progress), NOW);
  if (!beat) {
    return null;
  }
  return rows.formatBeatRow(row, beat, rows.modelOf(ledger, beat.tag, sid8), NOW, 100) as string;
};

test('the newest beat for a row shows its step, percentage and label', () => {
  const body = bodyFor(
    { name: 'stage-b', description: 'stage-b build', status: 'running' },
    '- 1:00 PM stage-b 1/5 read: first\n- 1:00 PM stage-b 2/5 tests: halfway\n',
  );
  assert.match(body ?? '', /^stage-b build · tests/);
  assert.match(body ?? '', /2\/5 40%$/);
  assert.equal(bodyFor({ name: 'other' }, '- 1:00 PM stage-b 2/5 tests: halfway\n'), null);
});

test('a beat outside its window, or with a step past its count, is not used', () => {
  const row = { name: 'stage-b', startTime: clockAt(13, 30) };
  assert.equal(bodyFor(row, '- 1:00 PM stage-b 2/5 tests: older than the agent\n'), null);
  assert.ok(
    bodyFor(row, '- 1:30 PM stage-b 2/5 tests: its start minute\n'),
    'the start minute counts',
  );
  assert.equal(bodyFor(row, '- 3:00 PM stage-b 2/5 tests: in the future\n'), null);
  assert.equal(bodyFor({ name: 'stage-b' }, '- 1:00 PM stage-b 6/5 tests: bad\n'), null);
  assert.ok(
    bodyFor({ name: 'stage-b' }, '- 11:00 PM stage-b 2/5 tests: no startTime, any beat\n'),
    'the window applies only with a start time',
  );
  assert.equal(beatsOf('- 1:00 PM x 0/5 tests: zero\n').length, 0);
});

test('a row names the beat tag’s model from this session’s ledger line, and nothing extra with none', () => {
  const progress =
    '- 1:00 PM with-model 2/5 tests: halfway\n- 1:00 PM no-model 2/5 tests: halfway\n- 1:00 PM effort-only 2/5 tests: halfway\n';
  const ledger =
    '- [running] sid:abcdef01 with-model (sonnet, high) — build it — started 1:00 PM ET, 11/11\n' +
    '- [running] sid:abcdef01 no-model — build it — started 1:00 PM ET, 11/11\n' +
    '- [running] sid:abcdef01 effort-only (high) — build it — started 1:00 PM ET, 11/11\n' +
    '- [running] sid:99999999 with-model (opus) — other session — started 1:00 PM ET, 11/11\n';
  const body = (name: string, sid8?: string) =>
    bodyFor({ name, description: name }, progress, ledger, sid8) ?? '';
  assert.match(body('with-model', 'abcdef01'), /^with-model · sonnet · tests/);
  assert.match(body('with-model', '99999999'), /^with-model · opus · tests/);
  assert.match(
    body('with-model', 'ffffffff'),
    /^with-model · tests/,
    'another session’s model is ignored',
  );
  assert.match(body('no-model', 'abcdef01'), /^no-model · tests/);
  assert.match(body('effort-only', 'abcdef01'), /^effort-only · tests/);
});

test('a row adds elapsed time, tokens and the activity, and cuts the left side to the width', () => {
  const row = {
    name: 'a',
    description: 'a very long description that will not fit in a narrow panel at all',
    label: 'reading files',
    startTime: NOW - 125_000,
    tokenCount: 1234,
  };
  const beat = beatsOf('- 1:00 PM a 1/2 read: x\n')[0];
  const wide = rows.formatBeatRow(row, beat, '', NOW, 200) as string;
  assert.match(wide, /read · reading files/);
  assert.match(wide, /1\/2 50% · 2m 5s · 1\.2k tokens$/);
  const narrow = rows.formatBeatRow(row, beat, '', NOW, 60) as string;
  assert.match(narrow, /…\s+1\/2 50% · 2m 5s · 1\.2k tokens$/);
  assert.equal(narrow.length, 60 - rows.ROW_MARGIN);
  assert.equal(rows.formatElapsed(NOW - 3_700_000, NOW), '1h 1m');
  assert.equal(rows.formatTokens(999), '999 tokens');
  assert.equal(rows.formatTokens(0), '');
});

const stateLine = (state: string): string =>
  ledgerLine(
    {
      v: 1,
      op: 'state',
      id: 'abcdef01:w',
      sid8: 'abcdef01',
      name: 'w',
      at: new Date().toISOString(),
      state,
    },
    { sid: 'abcdef01', name: 'w', state, notes: null } as unknown as LedgerAgent,
  ) + '\n';

test('a waiting row clears on every other state the ledger can write, and the state list matches the contracts', () => {
  const waiting = (...states: string[]) =>
    rows.waitingAgents(states.map(stateLine).join(''), 'abcdef01', Date.now()) as {
      name: string;
    }[];
  assert.deepEqual(
    waiting('waiting').map((one) => one.name),
    ['w'],
  );
  assert.deepEqual(
    rows
      .waitingAgents(
        stateLine('waiting') +
          '- [deploying] sid:abcdef01 w main to live\n- [note] sid:abcdef01 w hi\n',
        'abcdef01',
        Date.now(),
      )
      .map((one: { name: string }) => one.name),
    ['w'],
    'a [deploying] line is not a state',
  );
  assert.deepEqual(
    rows.LEDGER_STATES,
    [...OPEN_STATES, ...END_STATES],
    'the mod’s state list matches the contracts',
  );
  for (const state of [...OPEN_STATES, ...END_STATES].filter((one) => one !== 'waiting')) {
    assert.deepEqual(waiting('waiting', state), [], `a ${state} line clears the waiting row`);
  }
  assert.deepEqual(
    rows.waitingAgents(stateLine('waiting'), 'ffffffff', Date.now()),
    [],
    'another session',
  );
  assert.deepEqual(rows.waitingAgents(stateLine('waiting'), '', Date.now()), [], 'no session id');
});

test('waiting details: time and question parsed, other days dropped, details-less lines kept, hidden while listed running', () => {
  const ledger =
    '- [waiting] sid:abcdef01 lane:x today-agent — 1:05 PM ET, 11/11 — needs Eric: ship it? — notes.md\n' +
    "- [waiting] sid:abcdef01 old-agent — 1:05 PM ET, 11/10 — needs Eric: yesterday's — notes.md\n" +
    '- [waiting] sid:abcdef01 bare-agent — just waiting\n';
  const agents = rows.waitingAgents(ledger, 'abcdef01', NOW) as {
    name: string;
    time: string;
    question: string;
  }[];
  assert.deepEqual(agents, [
    { name: 'today-agent', time: '1:05 PM', question: 'ship it?' },
    { name: 'bare-agent', time: '', question: 'just waiting' },
  ]);
  const line = rows.formatWaitingLine(agents[0], 60) as string;
  assert.ok(line.endsWith('1:05 PM'));
  assert.ok(!line.includes('\u001b'), 'plain text: the band colors it through the Text props');
  assert.match(line, /today-agent · waiting · ship it\?\s+1:05 PM/);
  assert.equal(
    rows.isListed(agents[0], [{ name: 'x', description: 'Today Agent build', status: 'running' }]),
    true,
  );
  assert.equal(
    rows.isListed(agents[0], [{ name: 'today-agent', status: 'done' }]),
    false,
    'only running rows count',
  );
  assert.equal(
    rows.isListed(agents[0], [{ name: 'today-agent' }]),
    true,
    'a missing status counts as running',
  );
  assert.equal(rows.isListed(agents[0], []), false);
});

test('the mod folder is a plugin whose module exists, and the sources hold no personal path', () => {
  const manifest = JSON.parse(readFileSync(path.join(MOD, '.claude-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'subagent-rows');
  const hooks = JSON.parse(readFileSync(path.join(MOD, 'hooks/hooks.json'), 'utf8'));
  assert.deepEqual(hooks.modules, ['./register.ts']);
  for (const file of ['rows.ts', 'models.ts', 'files.ts', 'register.ts']) {
    assert.doesNotMatch(readFileSync(path.join(MOD, 'hooks', file), 'utf8'), /\/Users\//, file);
  }
});

test('the sources spell every mod call $.noun.event(...): no optional chaining or bare read on $', () => {
  for (const file of ['rows.ts', 'models.ts', 'files.ts', 'register.ts']) {
    const source = readFileSync(path.join(MOD, 'hooks', file), 'utf8');
    assert.doesNotMatch(source, /\$\.\w+\?\./, `${file}: $.noun?.`);
    assert.doesNotMatch(source, /\$\?\./, `${file}: $?.`);
    for (const use of source.matchAll(/\$\.(\w+)(?!\w|\.\w+\()/g)) {
      assert.fail(`${file}: $.${use[1]} is not called as $.${use[1]}.event(...)`);
    }
  }
});

// The wiring, against a fake mod API: what register.ts reads, which handlers it sets, what they return.
type Handler = (
  $: unknown,
  e: Record<string, unknown>,
  next: (e: unknown) => unknown,
) => Promise<unknown>;
const mount = () => {
  const handlers = new Map<string, Handler>();
  glue.register((_event: string, filter: { component: string }, handler: Handler) => {
    handlers.set(filter.component, handler);
  });
  return handlers;
};
const fake$ = (
  files: Record<string, string>,
  extra: Record<string, unknown> = {},
  env: Record<string, string> = { HOME: '/h' },
) => ({
  fs: {
    read: async (file: string) => {
      if (!(file in files)) {
        throw new Error(`no ${file}`);
      }
      return files[file];
    },
  },
  env: { get: async (name: string) => env[name] },
  clock: { now: async () => NOW },
  session: { id: async () => 'abcdef01-2345' },
  agent: { list: async () => [] },
  ui: { resolve: () => ({ Box: 'BoxEl', Text: 'TextEl' }) },
  ...extra,
});
const passthrough = (e: unknown) => ({ passed: e });

test('AgentRow: a beat sets body (paths from config.json under HOME, a ~/ expanded, the model by beat tag); no beat leaves the row', async () => {
  const files = {
    '/h/.once-upon/config.json': JSON.stringify({
      board_progress_file: '~/notes/progress.md',
      board_ledger_file: '/abs/ledger.md',
    }),
    '/h/notes/progress.md': '- 1:00 PM stage-b 2/5 tests: halfway\n',
    '/abs/ledger.md':
      '- [running] sid:abcdef01 stage-b (sonnet) — build — started 1:00 PM ET, 11/11\n',
  };
  const row = { name: 'stage-b', description: 'stage-b build', columns: 80 };
  const result = (await mount().get('AgentRow')?.(fake$(files), { props: row }, passthrough)) as {
    passed: { props: { body: string; name: string } };
  };
  assert.match(result.passed.props.body, /^stage-b build · sonnet · tests/);
  assert.match(result.passed.props.body, /2\/5 40%$/);
  assert.equal(result.passed.props.name, 'stage-b', 'other props kept');
  const none = (await mount().get('AgentRow')?.(
    fake$(files),
    { props: { name: 'unrelated' } },
    passthrough,
  )) as { passed: { props: { body?: string } } };
  assert.equal(none.passed.props.body, undefined);
  const noConfig = (await mount().get('AgentRow')?.(fake$({}), { props: row }, passthrough)) as {
    passed: { props: { body?: string } };
  };
  assert.equal(noConfig.passed.props.body, undefined, 'no config.json: the default row');
});

test('AgentRow: ONCE_UPON_HOME wins over HOME for config.json', async () => {
  const files = {
    '/custom/config.json': JSON.stringify({ board_progress_file: '/p.md' }),
    '/p.md': '- 1:00 PM stage-b 2/5 tests: halfway\n',
  };
  const result = (await mount().get('AgentRow')?.(
    fake$(files, {}, { HOME: '/h', ONCE_UPON_HOME: '/custom' }),
    { props: { name: 'stage-b' } },
    passthrough,
  )) as { passed: { props: { body?: string } } };
  assert.match(result.passed.props.body ?? '', /tests/);
});

test('AbovePrompt: this session’s waiting agents draw as blue lines; another session, a listed agent or a missing API draws nothing', async () => {
  const files = {
    '/h/.once-upon/config.json': JSON.stringify({ board_ledger_file: '/ledger.md' }),
    '/ledger.md':
      '- [waiting] sid:abcdef01 lane:x worker — 1:05 PM ET, 11/11 — needs Eric: ship it? — notes.md\n' +
      '- [waiting] sid:99999999 stranger — 1:05 PM ET, 11/11 — needs Eric: no — notes.md\n',
  };
  const drawn = (await mount().get('AbovePrompt')?.(
    fake$(files),
    { props: { bodyColumns: 80 } },
    passthrough,
  )) as {
    type: string;
    props: { flexDirection: string };
    children: { type: string; props: { color?: string }; children: string[] }[];
  };
  assert.equal(drawn.type, 'BoxEl');
  assert.equal(drawn.children.length, 1, 'only this session’s agent');
  assert.equal(drawn.children[0].type, 'TextEl');
  assert.equal(drawn.children[0].props.color, rows.WAITING_COLOR, 'the color is a prop');
  for (const child of drawn.children[0].children) {
    assert.ok(!child.includes('\u001b'), 'an element child holds no escape sequence');
  }
  assert.match(drawn.children[0].children[0], /worker · waiting · ship it\?\s+1:05 PM/);
  const survey = (await mount().get('AbovePrompt')?.(
    fake$(files),
    { props: { bodyColumns: 80, hasSurvey: true } },
    passthrough,
  )) as { passed: unknown };
  assert.ok(survey.passed, 'a survey holds the band: next(e), not our lines');
  const asRow = (await mount().get('AbovePrompt')?.(
    fake$(files, { agent: { list: async () => [{ name: 'worker', status: 'running' }] } }),
    { props: {} },
    passthrough,
  )) as { passed: unknown };
  assert.ok(asRow.passed, 'a running row for the agent hides the waiting line');
  const noSession = (await mount().get('AbovePrompt')?.(
    fake$(files, { session: undefined }),
    { props: {} },
    passthrough,
  )) as { passed: unknown };
  assert.ok(noSession.passed, 'no session id: nothing drawn');
  const brokenList = (await mount().get('AbovePrompt')?.(
    fake$(files, {
      agent: {
        list: async () => {
          throw new Error('no');
        },
      },
    }),
    { props: {} },
    passthrough,
  )) as { type: string };
  assert.equal(brokenList.type, 'BoxEl', 'a failing agent list does not hide the band');
});

test('shortModel: an alias stays, a full id becomes its family, an unknown id stays raw', () => {
  assert.equal(models.shortModel('sonnet'), 'sonnet');
  assert.equal(models.shortModel('claude-opus-5-5'), 'opus');
  assert.equal(models.shortModel('claude-sonnet-5-5'), 'sonnet');
  assert.equal(models.shortModel('gpt-x'), 'gpt-x');
  assert.equal(models.shortModel(undefined), '');
});

test('pickMeta: duplicate description takes the newest, a running row prefers an unfinished one', () => {
  const metas = [
    { description: 'job', model: 'old', mtime: 1, finished: true },
    { description: 'job', model: 'new', mtime: 5, finished: true },
    { description: 'other', model: 'x', mtime: 9 },
  ];
  assert.equal(models.pickMeta(metas, { name: 'job', status: 'completed' })?.model, 'new');
  const live = [...metas, { description: 'job', model: 'live', mtime: 2 }];
  assert.equal(models.pickMeta(live, { name: 'job', status: 'running' })?.model, 'live');
  assert.equal(models.pickMeta(metas, { name: 'nobody' }), null);
});

test('a row with no beat renders "name · model"', () => {
  assert.equal(
    rows.formatPlainRow({ name: 'scout' }, 'opus', NOW, 40).startsWith('scout · opus'),
    true,
  );
});

const SUB = '/h/.claude/projects/-w/abcdef01-2345/subagents';
const metaFile = (id: string, meta: Record<string, unknown>) => ({
  [`${SUB}/agent-${id}.meta.json`]: JSON.stringify(meta),
});
const bodyOf = async (
  files: Record<string, string>,
  names: string[],
  row: Record<string, unknown>,
) => {
  const all: Record<string, string> = {
    '/h/.once-upon/config.json': '{"board_ledger_file":"/l.md"}',
    ...files,
  };
  const $ = fake$(
    all,
    {
      fs: {
        read: async (file: string) => all[file] ?? Promise.reject(new Error(file)),
        list: async () => names,
      },
    },
    { HOME: '/h', PWD: '/w' },
  );
  const out = (await mount().get('AgentRow')?.($, { props: row }, passthrough)) as {
    passed: { props: { body?: string } };
  };
  return out.passed.props.body;
};

test('AgentRow: the model comes from the subagent files: alias, inherited full id, ledger fallback', async () => {
  const row = { name: 'scout', description: 'scout' };
  const alias = metaFile('a1', { description: 'scout', model: 'sonnet' });
  assert.match((await bodyOf(alias, ['agent-a1.meta.json'], row)) ?? '', /^scout · sonnet/);
  const inherited = {
    ...metaFile('a1', {
      description: 'scout',
      model: 'claude-sonnet-5-5',
      pickedEffortModel: 'claude-haiku-4-5',
    }),
    [`${SUB}/agent-a1.jsonl`]:
      '{"type":"user"}\n{"type":"assistant","message":{"model":"claude-opus-5-5"}}\n',
  };
  assert.match((await bodyOf(inherited, ['agent-a1.meta.json'], row)) ?? '', /^scout · opus/);
  const ledger = {
    '/l.md': '- [running] sid:abcdef01 scout (haiku) — go — started 1:00 PM ET, 11/11\n',
  };
  assert.match((await bodyOf(ledger, [], row)) ?? '', /^scout · haiku/);
  assert.equal(await bodyOf({}, [], row), undefined, 'no model anywhere: the default row');
  const twice = {
    ...metaFile('a1', { description: 'scout', model: 'haiku', finished: true }),
    ...metaFile('a2', { description: 'scout', model: 'opus', finished: true }),
  };
  const names = [
    { name: 'agent-a1.meta.json', mtime: 1 },
    { name: 'agent-a2.meta.json', mtime: 2 },
  ];
  assert.match(
    (await bodyOf(twice, names as never, { ...row, status: 'completed' })) ?? '',
    /^scout · opus/,
  );
});

const transcript = (model: string, stamp?: string) =>
  `{"type":"user"${stamp ? `,"timestamp":"${stamp}"` : ''}}\n{"type":"assistant","message":{"model":"${model}"}}\n`;

test('AgentRow: a transcript model is cached, so a second render reads no folder and no transcript', async () => {
  const reads: string[] = [];
  const all: Record<string, string> = {
    '/h/.once-upon/config.json': '{}',
    ...metaFile('a1', { description: 'scout' }),
    [`${SUB}/agent-a1.jsonl`]: transcript('claude-opus-5-5'),
  };
  const $ = fake$(
    all,
    {
      fs: {
        read: async (file: string) => {
          reads.push(file);
          return all[file] ?? Promise.reject(new Error(file));
        },
        list: async () => ['agent-a1.meta.json'],
      },
    },
    { HOME: '/h', PWD: '/w' },
  );
  const handler = mount().get('AgentRow');
  const row = { name: 'scout', description: 'scout' };
  const first = (await handler?.($, { props: row }, passthrough)) as never as {
    passed: { props: { body: string } };
  };
  assert.match(first.passed.props.body, /^scout · opus/);
  reads.length = 0;
  const second = (await handler?.($, { props: row }, passthrough)) as never as {
    passed: { props: { body: string } };
  };
  assert.match(second.passed.props.body, /^scout · opus/);
  assert.ok(!reads.some((file) => file.includes('/subagents/')), 'no subagent file re-read');
});

test('AgentRow: an id prop that names no meta file falls back to the listing', async () => {
  const files = metaFile('a1', { description: 'scout', model: 'haiku' });
  const body = await bodyOf(files, ['agent-a1.meta.json'], {
    name: 'scout',
    description: 'scout',
    id: 'toolu_01',
  });
  assert.match(body ?? '', /^scout · haiku/);
});

test('pickMeta: a meta joins on its name or the "<name>: " description prefix', () => {
  const metas = [
    { name: 'feat-x', description: 'something else', model: 'by-name' },
    { description: 'feat-y: author for bl_1', model: 'by-prefix' },
  ];
  assert.equal(models.pickMeta(metas, { name: 'feat-x' })?.model, 'by-name');
  assert.equal(models.pickMeta(metas, { description: 'feat-y' })?.model, 'by-prefix');
  assert.equal(models.pickMeta(metas, { name: 'feat-z' }), null);
});

test('pickMeta: a reused description goes to the run nearest the row’s startTime, without mtimes', () => {
  const metas = [
    { description: 'job', model: 'first', startedAt: 1000, finished: true },
    { description: 'job', model: 'second', startedAt: 9000, finished: true },
  ];
  const row = { name: 'job', status: 'completed', startTime: 1100 };
  assert.equal(models.pickMeta(metas, row)?.model, 'first');
  assert.equal(models.pickMeta(metas, { ...row, startTime: 8900 })?.model, 'second');
  assert.equal(
    models.firstTimestamp(transcript('x', '2026-12-09T10:00:00Z')),
    Date.parse('2026-12-09T10:00:00Z'),
  );
});

test('AgentRow: reused description with bare names picks the run by its transcript start', async () => {
  const start = Date.parse('2026-12-09T10:00:00Z');
  const files = {
    ...metaFile('a1', { description: 'scout', finished: true }),
    ...metaFile('a2', { description: 'scout', finished: true }),
    [`${SUB}/agent-a1.jsonl`]: transcript('claude-haiku-4-5', '2026-12-09T10:00:00Z'),
    [`${SUB}/agent-a2.jsonl`]: transcript('claude-opus-5-5', '2026-12-09T12:00:00Z'),
  };
  const body = await bodyOf(files, ['agent-a1.meta.json', 'agent-a2.meta.json'], {
    name: 'scout',
    description: 'scout',
    status: 'completed',
    startTime: start,
  });
  assert.match(body ?? '', /^scout · haiku/);
});

test('AgentRow: the first render logs the props keys and whether the folder lists, once', async () => {
  const logged: string[] = [];
  const handler = mount().get('AgentRow');
  const $ = fake$(
    { '/h/.once-upon/config.json': '{}' },
    {
      fs: { read: async () => '{}', list: async () => [] },
      log: { debug: (message: string) => void logged.push(message) },
    },
    { HOME: '/h', PWD: '/w' },
  );
  await handler?.($, { props: { name: 'a', agentId: 'x' } }, passthrough);
  await handler?.($, { props: { name: 'a', agentId: 'x' } }, passthrough);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /props \[name, agentId\].*list works/);
});

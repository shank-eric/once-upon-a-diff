/** `once-upon install-hooks` prints the settings blocks and writes nothing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { tmp, runCli } from './helpers.ts';
import {
  agentHooksText,
  claudeMdSuggestionText,
  subagentRowsText,
} from '@once-upon-a-diff/core/features/sessions/hook-setup';
import { ROOT } from './script-helpers.ts';

/** The nth JSON object in the printed lines (from a `{` line to the next `}` line). */
const blockOf = (lines: string[], nth = 0) => {
  let from = 0;
  for (let i = 0; i < nth; i++) {
    from = lines.indexOf('}', from) + 1;
  }
  const start = lines.indexOf('{', from);
  return JSON.parse(lines.slice(start, lines.indexOf('}', start) + 1).join('\n'));
};

test('install-hooks also prints the optional agent hooks beside the other hook scripts, and still writes nothing', async () => {
  const claude = tmp('install-hooks-agents-claude');
  const run = await runCli(tmp('install-hooks-agents-home'), ['install-hooks'], {
    CLAUDE_CONFIG_DIR: claude,
  });
  assert.equal(run.code, 0, run.stderr);
  const block = blockOf(run.stdout.split('\n'));
  const beats = path.join(ROOT, 'extras/hooks/auto-beat.sh');
  const finish = path.join(ROOT, 'extras/hooks/auto-finish-run.sh');
  const beat = [{ hooks: [{ type: 'command', command: beats }] }];
  assert.deepEqual(block.hooks.PostToolUse, [
    { hooks: [{ type: 'command', command: beats, async: true }] },
  ]);
  assert.deepEqual(block.hooks.SubagentStart, beat);
  assert.equal(block.hooks.PreToolUse, undefined);
  assert.deepEqual(block.hooks.SubagentStop, [{ hooks: [{ type: 'command', command: finish }] }]);
  assert.ok(statSync(beats).mode & 0o111 && statSync(finish).mode & 0o111, 'both are executable');
  assert.match(run.stdout, /once-upon dispatch/);
  assert.equal(agentHooksText('/x/y/auto-beat.sh').join('\n').includes('/x/y/auto-beat.sh'), true);
});

test('install-hooks also prints how to load the subagent-rows mod, naming a real mod folder, and writes nothing', async () => {
  const claude = tmp('install-hooks-mod-claude');
  const run = await runCli(tmp('install-hooks-mod-home'), ['install-hooks'], {
    CLAUDE_CONFIG_DIR: claude,
  });
  assert.equal(run.code, 0, run.stderr);
  const mod = path.join(ROOT, 'extras/mods/subagent-rows');
  const block = blockOf(run.stdout.split('\n'), 1);
  assert.deepEqual(block, { env: { CLAUDE_CODE_PLUGIN_DIRS: mod } });
  assert.match(run.stdout, new RegExp(`claude --plugin-dir '?${mod}`));
  assert.match(run.stdout, /subagentStatusLine/);
  const hooks = JSON.parse(readFileSync(path.join(mod, 'hooks/hooks.json'), 'utf8'));
  for (const file of hooks.modules) {
    assert.ok(statSync(path.join(mod, 'hooks', file)).isFile(), `${file} exists`);
  }
  assert.ok(statSync(path.join(mod, '.claude-plugin/plugin.json')).isFile());
  assert.ok(
    subagentRowsText('/x/extras/hooks/auto-beat.sh')
      .join('\n')
      .includes('/x/extras/mods/subagent-rows'),
  );
});

test('install-hooks ends with an optional CLAUDE.md line naming the once-upon-agents skill, and writes nothing', async () => {
  const claude = tmp('install-hooks-claudemd-claude');
  const run = await runCli(tmp('install-hooks-claudemd-home'), ['install-hooks'], {
    CLAUDE_CONFIG_DIR: claude,
  });
  assert.equal(run.code, 0, run.stderr);
  assert.ok(run.stdout.includes(`${claude}/CLAUDE.md`));
  assert.match(run.stdout, /read the once-upon-agents skill/);
  assert.match(run.stdout, /fixing a critic finding yourself/);
  assert.deepEqual(readdirSync(claude), []);
  assert.ok(claudeMdSuggestionText('/c').join('\n').includes('/c/CLAUDE.md'));
});

test('a hook script path with a space and a quote is one shell word in each printed command', () => {
  const lines = agentHooksText("/opt/a b/it's/extras/hooks/auto-beat.sh");
  const block = blockOf(lines);
  const quoted = (file: string) => `'/opt/a b/it'\\''s/extras/hooks/${file}'`;
  assert.deepEqual(block.hooks.SubagentStart, [
    { hooks: [{ type: 'command', command: quoted('auto-beat.sh') }] },
  ]);
  assert.deepEqual(block.hooks.SubagentStop, [
    { hooks: [{ type: 'command', command: quoted('auto-finish-run.sh') }] },
  ]);
});

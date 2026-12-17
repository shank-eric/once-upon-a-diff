// Only text: nothing here writes the user's settings.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const AUTO_BEAT_HOOK = 'auto-beat.sh';
export const AUTO_FINISH_HOOK = 'auto-finish-run.sh';

/** extras/hooks/auto-beat.sh in this checkout (six folders up from this file), or a placeholder when it is not there. */
export function autoBeatHookPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const found = path.resolve(here, ...Array(6).fill('..'), 'extras', 'hooks', AUTO_BEAT_HOOK);
  return existsSync(found) ? found : `/path/to/once-upon-a-diff/extras/hooks/${AUTO_BEAT_HOOK}`;
}

/** Claude Code's config folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
export const claudeConfigDir = (): string =>
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** The path as one shell word: bare when it is plain, else in single quotes. */
const shellQuote = (file: string): string =>
  /^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replaceAll("'", `'\\''`)}'`;

export function agentHooksText(script = autoBeatHookPath()): string[] {
  const dir = path.dirname(script);
  const command = (file: string) => shellQuote(path.join(dir, file));
  const block = {
    hooks: {
      PostToolUse: [
        { hooks: [{ type: 'command', command: command(AUTO_BEAT_HOOK), async: true }] },
      ],
      SubagentStart: [{ hooks: [{ type: 'command', command: command(AUTO_BEAT_HOOK) }] }],
      SubagentStop: [{ hooks: [{ type: 'command', command: command(AUTO_FINISH_HOOK) }] }],
    },
  };
  return [
    '',
    `Optional, for agents you launch by hand or with once-upon dispatch: merge this into the "hooks" in ${path.join(claudeConfigDir(), 'settings.json')} (nothing is written for you).`,
    ...JSON.stringify(block, null, 2).split('\n'),
    '',
    `${AUTO_BEAT_HOOK} gives every subagent a progress line (one per 20 s, from its tool calls) and, when nobody registered it, a ledger row, so a brief needs no beat lines;`,
    'a milestone `once-upon beat` still sets the N/M and is never overwritten.',
    `${AUTO_FINISH_HOOK} ends the run of a background agent that stopped without finishing it, and the row auto-beat.sh opened for an unregistered one.`,
    'Both hooks run /usr/bin/python3, so install it first or skip the block.',
  ];
}

export const SUBAGENT_ROWS_MOD = 'subagent-rows';

/** The subagent-rows mod's folder: extras/mods/subagent-rows, beside the extras/hooks folder the hook scripts are in. */
export const subagentRowsModPath = (script = autoBeatHookPath()): string =>
  path.join(path.dirname(script), '..', 'mods', SUBAGENT_ROWS_MOD);

/** Replaces extras/subagent-statusline.py; printed by `install-hooks`. */
export function subagentRowsText(script = autoBeatHookPath()): string[] {
  const mod = subagentRowsModPath(script);
  const env = { env: { CLAUDE_CODE_PLUGIN_DIRS: mod } };
  return [
    '',
    "Optional, for the subagent panel: the subagent-rows mod shows each subagent's newest beat and model in its row, and agents waiting on you in a band above the prompt.",
    `It is at ${mod}. Load it for one session with:`,
    `  claude --plugin-dir ${shellQuote(mod)}`,
    `or always, by merging this into ${path.join(claudeConfigDir(), 'settings.json')} (add it to any CLAUDE_CODE_PLUGIN_DIRS you already have, separated by ":"):`,
    ...JSON.stringify(env, null, 2).split('\n'),
    '',
    'Claude Code has deprecated the `subagentStatusLine` setting (extras/subagent-statusline.py): remove it once the mod is loaded and its rows look right.',
  ];
}

/** Suggests a CLAUDE.md line, since the once-upon-agents skill loads only before an Agent call or a heavy command; printed last. */
export function claudeMdSuggestionText(configDir = claudeConfigDir()): string[] {
  return [
    '',
    `Optional, for ${path.join(configDir, 'CLAUDE.md')}: the once-upon-agents skill loads itself only before an Agent call or a heavy command, so add this line to have it read before a hand fix too:`,
    "  Before launching a background agent, fixing a critic finding yourself or reworking an agent's branch, read the once-upon-agents skill.",
  ];
}

/**
 * `once-upon install-hooks` and doctor's Listen hook check: the hook that starts a queued Start listening in whatever
 * Claude Code session you use next (extras/hooks/listen-pending.sh). Only text: nothing here writes the user's settings.
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsMention } from '@once-upon-a-diff/adapters/claude-sessions/hook-install';

export const LISTEN_HOOK = 'listen-pending.sh';

/** extras/hooks/listen-pending.sh in this checkout (six folders up from this file), or a placeholder when it is not there. */
export function listenHookPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const found = path.resolve(here, ...Array(6).fill('..'), 'extras', 'hooks', LISTEN_HOOK);
  return existsSync(found) ? found : `/path/to/once-upon-a-diff/extras/hooks/${LISTEN_HOOK}`;
}

/** Claude Code's config folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
export const claudeConfigDir = (): string =>
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** The path as one shell word: bare when it is plain, else in single quotes. */
const shellQuote = (file: string): string =>
  /^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replaceAll("'", `'\\''`)}'`;

/** The `hooks` block for settings.json: the script on SessionStart and UserPromptSubmit, the two events it claims on. */
export function listenHookBlock(script = listenHookPath()): { hooks: Record<string, unknown[]> } {
  const entry = [{ hooks: [{ type: 'command', command: shellQuote(script) }] }];
  return { hooks: { SessionStart: entry, UserPromptSubmit: entry } };
}

/** What `once-upon install-hooks` prints: the block to merge into settings.json, and what it is for. Never written for you. */
export function installHooksText(
  script = listenHookPath(),
  configDir = claudeConfigDir(),
): string[] {
  return [
    `Add this to the "hooks" in ${path.join(configDir, 'settings.json')}, merging with any hooks you already have (nothing is written for you):`,
    '',
    ...JSON.stringify(listenHookBlock(script), null, 2).split('\n'),
    '',
    'It lets Start listening work from any terminal or the Desktop Code tab: when nothing can be typed into, the button queues a request,',
    'and the next message you send in a Claude Code session in that repo starts the listener. It needs jq, and does nothing when no request is queued.',
  ];
}

export const REQUIRE_BEATS_HOOK = 'require-beats.sh';
export const AUTO_FINISH_HOOK = 'auto-finish-run.sh';

/**
 * The two optional agent hooks beside the listen script: require-beats.sh (PreToolUse on the Agent tool) and
 * auto-finish-run.sh (SubagentStop). Printed after the listen block by `install-hooks`; never written for you.
 */
export function agentHooksText(script = listenHookPath()): string[] {
  const dir = path.dirname(script);
  const command = (file: string) => shellQuote(path.join(dir, file));
  const block = {
    hooks: {
      PreToolUse: [
        { matcher: 'Agent', hooks: [{ type: 'command', command: command(REQUIRE_BEATS_HOOK) }] },
      ],
      SubagentStop: [{ hooks: [{ type: 'command', command: command(AUTO_FINISH_HOOK) }] }],
    },
  };
  return [
    '',
    'Optional, for agents you launch by hand or with once-upon dispatch: merge these too.',
    ...JSON.stringify(block, null, 2).split('\n'),
    '',
    `${REQUIRE_BEATS_HOOK} stops an Agent launch whose brief has no "once-upon beat" line or whose beat line's agent name has no open run (or "no-beats"),`,
    'so every agent shows its progress and is registered first; skip it when you only launch with once-upon dispatch, which writes that line and registers the run.',
    `${AUTO_FINISH_HOOK} ends the run of a background agent that stopped without finishing it.`,
    `Both hooks run /usr/bin/python3; without it ${REQUIRE_BEATS_HOOK} refuses every Agent launch, so install python3 first or skip the block.`,
  ];
}

export const SUBAGENT_ROWS_MOD = 'subagent-rows';

/** The subagent-rows mod's folder: extras/mods/subagent-rows, beside the extras/hooks folder the listen script is in. */
export const subagentRowsModPath = (script = listenHookPath()): string =>
  path.join(path.dirname(script), '..', 'mods', SUBAGENT_ROWS_MOD);

/**
 * The optional subagent-rows mod (beat rows in the subagent panel, waiting agents above the prompt), which replaces
 * extras/subagent-statusline.py now that Claude Code is dropping `subagentStatusLine`. Printed after the agent hooks
 * by `install-hooks`; never written for you.
 */
export function subagentRowsText(script = listenHookPath()): string[] {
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

/** Whether the settings name the listen hook: true, false, or 'unreadable'. */
export const listenHookWired = (configDir = claudeConfigDir()): boolean | 'unreadable' =>
  settingsMention(configDir, LISTEN_HOOK);

/**
 * The optional CLAUDE.md line that makes a session load the once-upon-agents skill before launching agents or fixing
 * by hand (its description only triggers on an Agent call or a heavy command). Printed last by `install-hooks`; never written for you.
 */
export function claudeMdSuggestionText(configDir = claudeConfigDir()): string[] {
  return [
    '',
    `Optional, for ${path.join(configDir, 'CLAUDE.md')}: the once-upon-agents skill loads itself only before an Agent call or a heavy command, so add this line to have it read before a hand fix too:`,
    "  Before launching a background agent, fixing a critic finding yourself or reworking an agent's branch, read the once-upon-agents skill.",
  ];
}

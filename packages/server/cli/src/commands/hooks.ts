/** `once-upon install-hooks`: the settings.json blocks for the listen hook and the optional agent hooks, how to load the subagent-rows mod, and an optional CLAUDE.md line. It prints and never edits Claude Code's settings. */
import {
  agentHooksText,
  claudeMdSuggestionText,
  installHooksText,
  subagentRowsText,
} from '@once-upon-a-diff/core/features/sessions/hook-setup';
import { out } from '../output.ts';
import type { Command } from '../types.ts';

export const hookCommands: Command[] = [
  {
    name: 'install-hooks',
    usage: [
      '  once-upon install-hooks                                       print the settings.json "hooks" blocks (listen, require-beats, auto-finish), how to load the subagent-rows mod and an optional CLAUDE.md line for the once-upon-agents skill',
    ],
    run() {
      for (const line of [
        ...installHooksText(),
        ...agentHooksText(),
        ...subagentRowsText(),
        ...claudeMdSuggestionText(),
      ]) {
        out(line);
      }
    },
  },
];

/** `once-upon install-hooks`: the settings.json blocks that wire the listen hook, the optional agent hooks (require-beats, auto-finish) and how to load the subagent-rows mod. It prints and never edits Claude Code's settings. */
import {
  agentHooksText,
  installHooksText,
  subagentRowsText,
} from '@once-upon-a-diff/core/features/sessions/hook-setup';
import { out } from '../output.ts';
import type { Command } from '../types.ts';

export const hookCommands: Command[] = [
  {
    name: 'install-hooks',
    usage: [
      '  once-upon install-hooks                                       print the settings.json "hooks" blocks for extras/hooks/listen-pending.sh (Start listening), require-beats.sh, auto-finish-run.sh and how to load the subagent-rows mod',
    ],
    run() {
      for (const line of [...installHooksText(), ...agentHooksText(), ...subagentRowsText()]) {
        out(line);
      }
    },
  },
];

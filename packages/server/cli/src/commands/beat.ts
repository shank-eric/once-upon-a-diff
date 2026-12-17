import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { beatingClaudePid } from '@once-upon-a-diff/core/features/runs/service';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { AgentRegistry } from '@once-upon-a-diff/state/records/agents/registry/index';
import type { CliOpts, Command } from '../types.ts';
import { err } from '../output.ts';

const USAGE = 'usage: once-upon beat NAME N/M STEP [NOTE...] [--sid SID8] [--run ID]';

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

async function beat(home: string, _cfg: unknown, opts: CliOpts) {
  const [name, rawStep, label, ...note] = opts._ || [];
  if (!name || !rawStep || !label) {
    throw new Error(USAGE);
  }
  const step = /^\d+$/.test(rawStep) ? `${rawStep}/6` : rawStep;
  const [done, total] = step.split('/');
  if (!/^[1-9]\d?\/[1-9]\d?$/.test(step) || Number(done) > Number(total)) {
    throw new Error(`the step must be N/M with 1 <= N <= M <= 99, got '${rawStep}'`);
  }
  const registry = new AgentRegistry(home, {
    ledger: null,
    progress: readSettings(home).board.progressFile,
  });
  registry.beatOrLog(
    name,
    {
      n: done,
      of: total,
      step: label,
      note: note.join(' '),
      sid: text(opts.sid),
      run: text(opts.run),
      prefer: ownSession()?.slice(0, 8) ?? null,
      claudePid: await beatingClaudePid(ownSession()),
    },
    (line) => err(line + '\n'),
  );
}

export const beatCommands: Command[] = [
  {
    name: 'beat',
    usage: [
      "  once-upon beat NAME N/M STEP [NOTE...]                                           an agent's progress beat: a line in board_progress_file and a sign of life on its run",
      '                                                                                   N/M is where the agent is in its own plan (bare N means N/6), the last beat is M/M; STEP is one word',
    ],
    run: beat,
  },
];

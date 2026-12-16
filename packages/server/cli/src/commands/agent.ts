/*
 * Agents from the terminal: `once-upon agent start|state|beat|finish|list`. The launching session (or the agent itself)
 * registers an agent and reports on it; each call is an event in <home>/agents.jsonl (state/src/records/agents/events.ts), in-process,
 * and the board reads it from there. When the settings name a ledger or a progress file, each event also appends its
 * log line to it, so those files stay logs written by this command, for people and scripts (the board never reads them).
 * `--no-mirror` skips those lines, for a caller that writes the progress line itself, so one beat is one line. It goes after the words: a flag takes the next word.
 */
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { sweepStatusLines } from '@once-upon-a-diff/core/features/sessions/status-lines';
import {
  startRun,
  finishRun,
  openSelfRun,
  beatingClaudePid,
} from '@once-upon-a-diff/core/features/runs/service';
import { carryReport } from '@once-upon-a-diff/core/features/review/carry-approval';
import { out } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import { newCall, text, type Call, type Verb } from './agent-call.ts';
import { AGENT_USAGE, USAGE } from './agent-usage.ts';
import { clearedByStart, relatedHint, startInput, startLine, startText } from './agent-start.ts';
import { UNNAMED } from './agent-unnamed.ts';

function left({ registry, name, sid, who }: Call) {
  const { run, marked } = registry.left(name, { sid, by: who });
  return out(
    `${agentKey(run)} findings ${marked ? 'marked as left for the reader' : 'were already marked as left for the reader'}`,
  );
}

function ack({ registry, name, sid, who }: Call) {
  const { run: acked, acked: wrote } = registry.ack(name, { sid, by: who });
  return out(`${agentKey(acked)} ${wrote ? 'acknowledged' : 'was already acknowledged'}`);
}

async function start(call: Call) {
  const { home, opts, mirror, warn } = call;
  const started = await startRun(home, startInput(call), { warn, mirror });
  // the day-old status line files of gone sessions go with a start that was accepted (housekeeping, not part of the run)
  await sweepStatusLines(home);
  const cleared = clearedByStart(home, started);
  if (cleared) {
    warn(cleared);
  }
  const hint = relatedHint(started);
  if (hint) {
    warn(hint); // stderr: stdout stays the id line (callers split it on spaces)
  }
  // a critic or fixer never makes a card, so --new-card is no way out for them (core says who: joinsByBranch)
  const another = started.newCardAllowed ? ' --new-card starts another.' : '';
  return out(startText(started, startLine(opts, started), another));
}

async function state({ opts, registry, warn, name, sid, run, prefer, who }: Call) {
  registry.state(
    name,
    {
      state: text(opts.state) as 'running',
      outcome: text(opts.outcome),
      findings: text(opts.findings),
      notes: text(opts.notes),
      sid,
      run,
      prefer,
      by: who,
      claudePid: await beatingClaudePid(ownSession()),
    },
    warn,
  );
  return out(`${name} ${text(opts.state)}`);
}

async function beat({ registry, warn, name, words, sid, run, prefer, who }: Call) {
  const [step, label, ...note] = words;
  const [done, total] = (step ?? '').split('/');
  registry.beat(
    name,
    {
      n: done,
      of: total,
      step: label,
      note: note.join(' '),
      sid,
      run,
      prefer,
      claudePid: await beatingClaudePid(ownSession()),
      by: who,
    },
    warn,
  );
  return out(`${name} ${step} ${label}`);
}

function finish({ home, opts, mirror, warn, name, sid, run, prefer, who }: Call) {
  const finished = finishRun(
    home,
    name,
    {
      state: (text(opts.state) ?? undefined) as 'done' | undefined,
      outcome: text(opts.outcome),
      result: {
        commit: text(opts.commit),
        pr: text(opts.pr),
        branch: text(opts.branch),
        card: text(opts.card),
      },
      findings: text(opts.findings),
      notes: text(opts.notes),
      sid,
      run,
      prefer,
      by: who,
    },
    { warn, mirror },
  );
  // a fixer's commit on an approved story's card keeps the approval (carry-approval.ts)
  const carried = carryReport(home, finished);
  const approval = carried ? `, ${carried.said}` : '';
  return out(`${name} finished${approval}`);
}

/** The verbs on one run, by its name. */
const NAMED: Record<string, Verb> = { ack, left, start, state, beat, finish };

/**
 * --self: a parent session's own run. `start` mints its name (a NAME typed beside it is the refusal's to name); the others find
 * the session's newest open run of its own, so the first word is the next argument's, not a name.
 */
function ownRun(call: Call, first: string | undefined, rest: string[]): Call {
  const mine = ownSession()?.slice(0, 8);
  if (!mine) {
    throw new Error('--self needs a Claude session (CLAUDE_CODE_SESSION_ID is not set)');
  }
  const open = openSelfRun(call.registry.agents(), mine, call.run);
  if (!open) {
    throw new Error(
      'no open self run for this session: start one with once-upon agent start --self --role author|fixer|research|helper',
    );
  }
  return {
    ...call,
    name: open.name,
    sid: open.sid,
    words: first === undefined ? rest : [first, ...rest],
  };
}

const isOwnRunVerb = (verb: string | undefined) => ['state', 'beat', 'finish'].includes(verb ?? '');

async function agent(home: string, _cfg: Config, opts: CliOpts) {
  const [verb = '', first, ...rest] = opts._ || [];
  const call = newCall(home, opts, first, rest);
  if (Object.hasOwn(UNNAMED, verb)) {
    return UNNAMED[verb](call);
  }
  const named = opts.self && isOwnRunVerb(verb) ? ownRun(call, first, rest) : call;
  const mintsName = opts.self && verb === 'start';
  if (!Object.hasOwn(NAMED, verb) || !(named.name || mintsName)) {
    throw new Error(USAGE);
  }
  return NAMED[verb](named);
}

export const agentCommands: Command[] = [
  {
    name: 'agent',
    subs: [
      'start',
      'state',
      'beat',
      'finish',
      'ack',
      'left',
      'auto-finish',
      'auto-beat',
      'end-session',
      'sweep',
      'list',
    ],
    usage: AGENT_USAGE,
    run: agent,
  },
];

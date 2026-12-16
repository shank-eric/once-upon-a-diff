import { agentId } from '@once-upon-a-diff/terms/ids';
import { sweepStatusLines } from '@once-upon-a-diff/core/features/sessions/status-lines';
import { lastActivity, stateWord } from '@once-upon-a-diff/state/records/agents/ledger';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import { sessionGone } from '@once-upon-a-diff/state/records/agents/registry/sweep';
import {
  runRegistry,
  liveWrites,
  trustedLiveness,
  autoFinishRun,
  autoBeat,
} from '@once-upon-a-diff/core/features/runs/service';
import { SID_RE } from '@once-upon-a-diff/terms/patterns';
import { out } from '../output.ts';
import { text, type Call, type Verb } from './agent-call.ts';

/** `agent sweep`: runs of a gone session and runs silent for a day that owe beats are closed (registry.ts `sweep`); `agent start` does the same as it writes. */
async function sweep({ home, opts, registry }: Call) {
  const dry = !!opts['dry-run'];
  const liveness = await trustedLiveness(home);
  const swept = registry.sweep({
    dryRun: dry,
    ...liveness,
    lastWrite: await liveWrites(home, registry.agents()),
  });
  // the day-old status line files of gone sessions go here too, not on the board's read
  const lines = dry ? [] : await sweepStatusLines(home);
  const said = [
    ...swept.map(
      (one) =>
        `${agentKey(one)} ${dry ? 'would be stopped' : 'stopped'}: ${sessionGone(one, { ...liveness, agents: registry.agents() }) ? 'its session is gone' : `silent since ${lastActivity(one)?.toISOString() ?? 'its start'}`}`,
    ),
    ...(lines.length ? [`${lines.length} status line file(s) of gone sessions removed`] : []),
  ];
  return out(said.length ? said.join('\n') : 'Nothing to sweep.');
}

/** `agent auto-beat`: the subagent PostToolUse and SubagentStart hooks call this: a progress line only, never an event; it never fails and says nothing. */
function autoBeatVerb({ home, opts }: Call) {
  try {
    autoBeat(home, {
      transcript: text(opts.transcript),
      session: text(opts.session),
      agentType: text(opts.type),
      tool: text(opts.tool),
      detail: text(opts.detail),
      claudePid: Number(text(opts['claude-pid'])) || null,
    });
  } catch {
    // a hook never holds a tool call
  }
  return undefined;
}

/** `agent auto-finish`: the SubagentStop hook calls this on every subagent that stops: it never fails, and says nothing unless it ended a run. */
function autoFinish({ home, opts }: Call) {
  try {
    const ended = autoFinishRun(home, {
      transcript: text(opts.transcript),
      session: text(opts.session),
    });
    return ended ? out(`${ended} auto-finished`) : undefined;
  } catch {
    return undefined;
  }
}

/** `agent end-session`: the SessionEnd hook calls this when a Claude session ends: it closes that session's open runs (never an editor's). It never fails. */
function endSession({ home, opts }: Call) {
  try {
    const session = text(opts.session)?.slice(0, 8) ?? '';
    const ended = SID_RE.test(session) ? runRegistry(home).endSessionRuns(session) : [];
    return ended.length ? out(`${ended.length} run(s) of session ${session} ended`) : undefined;
  } catch {
    return undefined;
  }
}

/** One line of `agent list`: id, kind, state, beat, minutes since its last sign, task. */
function listLine(one: ReturnType<ReturnType<typeof runRegistry>['agents']>[number], now: number) {
  const beat = one.beat ? `${one.beat.n}/${one.beat.of} ${one.beat.step}` : '-';
  const last = lastActivity(one);
  const quiet = last ? `${Math.round((now - last.getTime()) / 60000)}m ago` : '-';
  return [agentId(one.sid, one.name), one.kind, stateWord(one), beat, quiet, one.task].join('\t');
}

function list({ opts, registry }: Call) {
  const agents = registry.agents().filter((one) => opts.all || runIsOpen(one));
  if (opts.json) {
    return out(JSON.stringify(agents, null, 2));
  }
  const now = Date.now();
  return out(
    agents.length ? agents.map((one) => listLine(one, now)).join('\n') : 'No registered agents.',
  );
}

/** The verbs that take no run's name. */
export const UNNAMED: Record<string, Verb> = {
  sweep,
  'auto-finish': autoFinish,
  'auto-beat': autoBeatVerb,
  'end-session': endSession,
  list,
};

/*
 * Agents from the terminal: `once-upon agent start|state|beat|finish|list`. The launching session (or the agent itself)
 * registers an agent and reports on it; each call is an event in <home>/agents.jsonl (state/src/records/agents/events.ts), in-process,
 * and the board reads it from there. When the settings name a ledger or a progress file, each event also appends its
 * log line to it, so those files stay logs written by this command, for people and scripts (the board never reads them).
 * `--no-mirror` skips those lines, for a caller that writes the progress line itself, so one beat is one line. It goes after the words: a flag takes the next word.
 */
import { agentId } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { sweepStatusLines } from '@once-upon-a-diff/core/features/sessions/status-lines';
import {
  keepsApproval,
  lastActivity,
  stateWord,
} from '@once-upon-a-diff/state/records/agents/ledger';
import { agentKey } from '@once-upon-a-diff/state/queues/backlog/claims';
import { runIsOpen } from '@once-upon-a-diff/state/records/agents/events';
import { sessionGone } from '@once-upon-a-diff/state/records/agents/registry/sweep';
import {
  runRegistry,
  startRun,
  liveWrites,
  trustedLiveness,
  finishRun,
  autoFinishRun,
  autoBeat,
  openSelfRun,
  type StartedRun,
  roundNote,
  beatingClaudePid,
} from '@once-upon-a-diff/core/features/runs/service';
import {
  carryReport,
  clearForNewWork,
} from '@once-upon-a-diff/core/features/review/carry-approval';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { SID_RE } from '@once-upon-a-diff/terms/patterns';
import { out, err } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import { cwdOf } from '../run-context.ts';

const USAGE =
  'usage: once-upon agent start NAME [--kind author|critic|helper|research|storyteller | --role author|fixer|critic|storyteller|helper|research] [--standing] [--deploy-fix|--rebase|--conflict-fix] --task TEXT|--task-file PATH [--sid SID8] [--model M] [--effort E]\n' +
  '                             [--repo owner/name] [--branch NAME] [--pr N (its head branch, read through gh)] [--cwd DIR] [--card ID | --new-card] [--notes PATH]\n' +
  '                             [--resume  another pass of this session’s finished run of NAME: same card, a new run, no --task; refused on a landed or dropped card and with --self]\n' +
  '                             [--replaces NAME  the earlier run of this session this one retries: once this one finishes done, that one, if it failed, leaves the board]\n' +
  '                             with --card the card gives the repo and branch and --role says the kind: --kind, --lane, a --repo or --branch the card has, and a --pr when it has a branch, are refused (a card with no branch takes --pr or --branch and is stamped with it); --lane is ignored without a card\n' +
  '                             a start with no --card in a session whose earlier no-card run (on any repo, active in the last 4 hours) has its own card prints a hint on stderr: backlog drop NEW --into EARLIER makes it one card\n' +
  '       once-upon agent state NAME --state running|waiting|review|plan|fixing [--outcome TEXT|--outcome-file PATH] [--findings N] [--notes PATH] [--sid SID8] [--run ID]\n' +
  '       once-upon agent beat NAME N/M STEP [NOTE...] [--sid SID8] [--no-mirror]\n' +
  '       once-upon agent finish NAME [--state done|failed|stopped] [--outcome TEXT|--outcome-file PATH] [--commit SHA] [--pr N] [--branch NAME] [--card ID] [--findings N] [--notes PATH] [--sid SID8] [--run ID]\n' +
  '                              with none of --commit, --pr, --branch and --card, a registered branch that moved since the start is recorded as the result\n' +
  "       once-upon agent left NAME [--sid SID8]  mark a done critic's findings as left for the reader ('Agent review:' comments): the card stops waiting in Agent checks for a fix\n" +
  '       once-upon agent ack NAME [--sid SID8]   acknowledge a failed run: it stops holding its card in Error; a card built on a recorded commit stays built (rows 5/6), any other goes back to Backlog, tried (a failed run only)\n' +
  "       once-upon agent auto-finish --transcript PATH [--session ID]   the SubagentStop hook's verb: ends the run of a subagent that stopped with it still running (always exits 0)\n" +
  "       once-upon agent auto-beat --transcript PATH [--session ID] [--type T] [--tool NAME] [--detail TEXT] [--claude-pid PID]   the subagent hooks' verb: a progress line for the subagent, and a hook row when nobody registered it (always exits 0)\n" +
  "       once-upon agent end-session --session ID   the SessionEnd hook's verb: ends the session's open runs but an editor's (always exits 0)\n" +
  '       once-upon agent sweep [--dry-run]\n' +
  '       once-upon agent list [--all] [--json]';

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** One call of `agent VERB`: what every verb reads, with the name and words a self run has already resolved. */
interface Call {
  home: string;
  opts: CliOpts;
  registry: ReturnType<typeof runRegistry>;
  /** the caller already wrote the progress line (the caller echoes the progress line itself): the event is all this call adds */
  mirror: 'none' | 'both';
  warn: (line: string) => void;
  sid: string | null;
  run: string | null;
  /** a subagent's own session breaks a tie between two sessions' open runs of one name (its sid is unknown to it otherwise) */
  prefer: string | null;
  who: string | null;
  name: string;
  words: string[];
}

type Verb = (call: Call) => unknown;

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

/**
 * A no-card start whose session has recent no-card runs of its own: they are likely one piece of work with two cards, and
 * `backlog drop --into` makes it one (moves this run onto the earlier card, nothing retyped).
 */
function relatedHint(started: StartedRun): string {
  const { related, card } = started;
  if (!related.length || !card) {
    return '';
  }
  const names = related
    .map(
      (one) =>
        `${one.run} (${one.card}, ${one.minutesAgo}m ago${one.repo ? `, on ${one.repo}` : ''})`,
    )
    .join(', ');
  const [latest] = related;
  // `backlog drop` refuses a card on another repo: a start with --card (which gives the run the card's repo) is the way
  const how = latest.dropsInto
    ? `once-upon backlog drop ${card} --into ${latest.card} (or pass --card ${latest.card} on the next start)`
    : `pass --card ${latest.card} on the next start (${latest.card} is on another repo than this run, so a drop into it would be refused)`;
  return (
    `once-upon: this session already started ${names} with no --card, and this run has its own card ${card}. ` +
    `If it is the same work, make it one card: ${how}. Different work: ignore this.`
  );
}

type Started = Awaited<ReturnType<typeof startRun>>;

/** What a start prints: the run's line, the card it joined, and the review round it is in (the pushed tip it starts from). */
function startText(started: Started, line: string, another: string): string {
  const joined = started.joined
    ? `${line}\njoined ${started.joined.card} (${started.joined.title}): the open card on ${started.joined.branch}.${another}`
    : line;
  return started.round ? `${joined}\n${roundNote(started.round)}` : joined;
}

/** Clears the card's approval when the run the start registered is new work, read from what the ledger holds for it (a resume takes its role from the earlier run, a `--kind author` start has none). */
function clearedByStart(home: string, started: Started): string | null {
  const run = started.card
    ? readAgents(home).agents.find((one) => one.run === started.run)
    : undefined;
  if (!run || !started.card) {
    return null;
  }
  return clearForNewWork(home, {
    card: started.card,
    role: run.role ?? (run.kind === 'author' ? 'author' : null),
    plan: run.earlier?.at(-1)?.planned === true,
    keeps: keepsApproval(run),
  });
}

async function start({ home, opts, mirror, warn, sid, who, name, words }: Call) {
  const started = await startRun(
    home,
    {
      name,
      self: !!opts.self,
      sid,
      session: ownSession(),
      kind: opts.kind === undefined ? undefined : (text(opts.kind) ?? ''), // a bare --kind still counts as typed
      role: text(opts.role),
      // absent carries over from the earlier run; `--standing` or `--standing true` sets it, `--standing false` clears it
      standing: opts.standing === undefined ? undefined : opts.standing !== 'false',
      ...(opts['deploy-fix'] ? { deployFix: true } : {}),
      ...(opts['conflict-fix'] ? { conflictFix: true } : {}),
      ...(opts.rebase ? { rebase: true } : {}),
      task: text(opts.task) ?? words.join(' '),
      model: text(opts.model),
      effort: text(opts.effort),
      repo: text(opts.repo),
      branch: text(opts.branch),
      pr: text(opts.pr),
      cwd: path.resolve(cwdOf(), text(opts.cwd) ?? '.'),
      card: text(opts.card),
      newCard: !!opts['new-card'],
      resume: !!opts.resume,
      replaces: text(opts.replaces),
      lane: text(opts.lane),
      notes: text(opts.notes),
      by: who,
      slots: opts.slots,
    },
    { warn, mirror },
  );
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
  // the card a start made is printed beside the run's id, so a later run on the same work (a critic of it) can pass --card; so is
  // the card a start joined. A start that named its card prints nothing extra
  const line = `${started.id} ${started.run}${started.card && (!opts.card || started.joined) ? ` ${started.card}` : ''}`;
  // a critic or fixer never makes a card, so --new-card is no way out for them (core says who: joinsByBranch)
  const another = started.newCardAllowed ? ' --new-card starts another.' : '';
  return out(startText(started, line, another));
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

/** The verbs that take no run's name. */
const UNNAMED: Record<string, Verb> = {
  sweep,
  'auto-finish': autoFinish,
  'auto-beat': autoBeatVerb,
  'end-session': endSession,
  list,
};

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
  const mirror = opts['no-mirror'] ? 'none' : 'both';
  const call: Call = {
    home,
    opts,
    registry: runRegistry(home, mirror),
    mirror,
    warn: (line) => err(line + '\n'),
    sid: text(opts.sid),
    run: text(opts.run),
    prefer: ownSession()?.slice(0, 8) ?? null,
    who: text(opts.by),
    name: first ?? '',
    words: rest,
  };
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
    usage: [
      '  once-upon agent start NAME --kind author|critic|helper|research|storyteller --task TEXT   register an agent the board shows (its sid comes from the session; prints its id and run)',
      "                                                                                   --card ID: the card it works on, which gives it its repo and branch (a critic, fixer or storyteller needs one; --role says which, and --kind, --lane and a --repo, --branch or --pr the card already answers are refused); --pr or --branch on a card with no branch becomes the card's branch. --lane is ignored without a card",
      '                                                                                   no --card: the run is its own card (a card is stored for it: its id is printed after the run id, for a critic of the work to pass as --card); a restart of the same name stays on it, --new-card starts another',
      '                                                                                   --standing: a long-lived helper (the backlog clerk), in the Helpers row, never a card; put it before another flag. A restart of the same name may leave out --kind and --standing: they carry over (--standing false clears it)',
      '                                                                                   --replaces NAME: the earlier run of this session this one retries (a deploy run after a failed one): once this one finishes done, the failed one leaves the board',
      '  once-upon agent state NAME --state running|waiting|review|plan|fixing            move it: a plan to check, a question, parked on a story review, fixing findings',
      '  once-upon agent beat NAME N/M STEP [NOTE...]                                     a progress beat, and a sign of life',
      '  once-upon agent finish NAME [--state done|failed|stopped] [--outcome TEXT]       it is over: --commit, --pr, --branch and --card say what it made',
      "  once-upon agent left NAME [--sid SID8]                                           mark a done critic's findings as left for the reader ('Agent review:' comments): the card stops waiting in Agent checks for a fix",
      '  once-upon agent ack NAME [--sid SID8]                                            acknowledge a failed run: it stops holding its card in Error and no longer reads as failed; a card built on a recorded commit stays built, any other goes back to Backlog, tried (a failed run only)',
      '  once-upon agent auto-finish --transcript PATH [--session ID]                     the SubagentStop hook (extras/hooks/auto-finish-run.sh) runs it: ends the run of a subagent that stopped with it still running or fixing, as failed for an author or critic (outcome "stopped without agent finish"), else done (outcome auto-finished). Its own finish later replaces that. Always exits 0',
      "  once-upon agent auto-beat --transcript PATH [--session ID] [--type T] [--tool NAME] [--detail TEXT] [--claude-pid PID]   the subagent hooks (extras/hooks/auto-beat.sh) run it: a progress line only (the open run's N/M and step, else 1/1 working), no event, so a milestone beat is never overwritten; a subagent nobody registered gets a ledger row (kind helper, no card, not on the board as a run) that SubagentStop ends. Always exits 0",
      '  once-upon agent end-session --session ID                                         the SessionEnd hook (extras/hooks/board-status.sh) runs it: ends every running or fixing run of that session (stopped, outcome "its session ended"), never one parked on a question, plan or review, never an editor\'s or a standing helper\'s. Always exits 0',
      '  once-upon agent sweep [--dry-run]                                                stop runs whose Claude session is gone (any open run but a story review, an editor included; its session id and its Claude process must both be gone) and runs silent for 24 hours that owe beats (running or fixing); agent start does it as it writes',
      '                                                                                   the quiet rule is for authors and critics only; never one parked on a question, plan or review while its session lives, nor a helper of any kind, a storyteller or an editor',
      '  once-upon agent list [--all] [--json]                                            the registered agents (open ones, or all)',
    ],
    run: agent,
  },
];

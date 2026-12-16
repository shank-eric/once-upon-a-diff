import path from 'node:path';
import { keepsApproval } from '@once-upon-a-diff/state/records/agents/ledger';
import {
  roundNote,
  type RunStartInput,
  type StartedRun,
} from '@once-upon-a-diff/core/features/runs/service';
import { clearForNewWork } from '@once-upon-a-diff/core/features/review/carry-approval';
import { ownSession } from '@once-upon-a-diff/core/features/listeners/service';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { cwdOf } from '../run-context.ts';
import { text, type Call } from './agent-call.ts';
import type { CliOpts } from '../types.ts';

/**
 * A no-card start whose session has recent no-card runs of its own: they are likely one piece of work with two cards, and
 * `backlog drop --into` makes it one (moves this run onto the earlier card, nothing retyped).
 */
export function relatedHint(started: StartedRun): string {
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

/** What a start prints: the run's line, the card it joined, and the review round it is in (the pushed tip it starts from). */
export function startText(started: StartedRun, line: string, another: string): string {
  const joined = started.joined
    ? `${line}\njoined ${started.joined.card} (${started.joined.title}): the open card on ${started.joined.branch}.${another}`
    : line;
  return started.round ? `${joined}\n${roundNote(started.round)}` : joined;
}

/** Clears the card's approval when the run the start registered is new work, read from what the ledger holds for it (a resume takes its role from the earlier run, a `--kind author` start has none). */
export function clearedByStart(home: string, started: StartedRun): string | null {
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

export function startInput({ opts, sid, who, name, words }: Call): RunStartInput {
  return {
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
  };
}

/**
 * The card a start made is printed beside the run's id, so a later run on the same work (a critic of it) can pass --card; so is
 * the card a start joined. A start that named its card prints nothing extra.
 */
export function startLine(opts: CliOpts, started: StartedRun): string {
  const card = started.card && (!opts.card || started.joined) ? ` ${started.card}` : '';
  return `${started.id} ${started.run}${card}`;
}

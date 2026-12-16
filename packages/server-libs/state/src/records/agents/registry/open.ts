/** Finding the open run an event is for. */
import { SID_RE } from '@once-upon-a-diff/terms/patterns';
import { runIsLive, runIsOpen } from '../events.ts';
import { optional } from '@once-upon-a-diff/foundation/input';
import type { LedgerAgent } from '../ledger.ts';
import type { RegistryCore, Target } from './types.ts';

/** The open run an event is for: see `AgentRegistry.open`. */
export function openRun(
  registry: RegistryCore,
  name: string,
  target: Target,
  warn?: (text: string) => void,
): LedgerAgent {
  const wanted = optional(target.sid, 'the session id', SID_RE);
  const prefer = wanted ? null : optional(target.prefer, 'the session id', SID_RE);
  const runs = candidateRuns(registry, name, target, wanted);
  const best = newestOf(runs, prefer);
  if (!best) {
    throw noOpenRunError(registry, name, target, { wanted, prefer });
  }
  if (runs.length > 1 && !wanted && best.sid !== prefer) {
    warn?.(
      `once-upon: ${runs.length} open runs named ${name}; using the newest (sid ${best.sid}). Pass --sid to pick one`,
    );
  }
  return best;
}

function candidateRuns(
  registry: RegistryCore,
  name: string,
  target: Target,
  wanted: string | null,
): LedgerAgent[] {
  const nowMs = (target.at ?? new Date()).getTime();
  return registry
    .agents()
    .filter(
      (one) =>
        one.name === name &&
        (!wanted || one.sid === wanted) &&
        (!target.run || one.run === target.run) &&
        (wanted || target.run ? runIsOpen(one) : runIsLive(one, nowMs)),
    );
}

function newestOf(runs: LedgerAgent[], prefer: string | null): LedgerAgent | undefined {
  const rank = (one: LedgerAgent) => Number(one.sid === prefer);
  return [...runs].sort(
    (first, second) =>
      rank(second) - rank(first) ||
      (second.started?.getTime() ?? 0) - (first.started?.getTime() ?? 0),
  )[0];
}

function noOpenRunError(
  registry: RegistryCore,
  name: string,
  target: Target,
  session: { wanted: string | null; prefer: string | null },
): Error {
  const { wanted, prefer } = session;
  // only the caller's own session's finished run can be resumed (--resume finds no other)
  const own = wanted ?? prefer;
  const finished = registry
    .agents()
    .some((one) => one.name === name && one.sid === own && !runIsOpen(one));
  return new Error(
    `no open run of ${name}${wanted ? ` for session ${wanted}` : ''}${target.run ? ` with run ${target.run}` : ''}: start it first${finished ? ` (if you were resumed to continue this work: \`agent start ${name} --resume\` keeps its card)` : ''}${sidHint(registry, name, !wanted && !target.run)}`,
  );
}

/** For the no-open-run error: an open run of the name that was not searched (another session's, or stale) is named by its --sid. */
function sidHint(registry: RegistryCore, name: string, searchedAll: boolean): string {
  const elsewhere = searchedAll
    ? registry.agents().filter((one) => one.name === name && runIsOpen(one))
    : [];
  return elsewhere.length
    ? ` (an open run of ${name} exists in another session or is stale: pass --sid ${elsewhere.map((one) => one.sid).join(' or --sid ')})`
    : '';
}

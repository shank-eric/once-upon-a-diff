// Left alone: a storyteller still running, one of another story, and a same-named run in another session (the binding records its owner).
import { RUN_NAME_MAX } from '@once-upon-a-diff/terms/patterns';
import { runRegistry } from './registry.ts';

/** `previous` is null when the story had no binding; its session is null when not recorded, so the name alone decides. */
export function supersedeStoryteller(
  home: string,
  previous: { agent: string; session: string | null } | null,
  newAgent: string,
  warn: (line: string) => void,
): void {
  if (!previous || previous.agent === newAgent) {
    return;
  }
  const registry = runRegistry(home);
  // a run's sid is the front of the full session id the binding records
  const isOfSession = (sid: string, session: string | null): boolean =>
    !session || session.startsWith(sid);
  const isParkedPrevious = (old: ReturnType<typeof registry.agents>[number]): boolean =>
    old.name === previous.agent &&
    isOfSession(old.sid, previous.session) &&
    old.state === 'waiting' &&
    (old.role === 'storyteller' || old.kind === 'storyteller');
  for (const old of registry.agents().filter(isParkedPrevious)) {
    try {
      registry.finish(
        old.name,
        {
          sid: old.sid,
          run: old.run,
          state: 'done',
          outcome: `superseded by ${newAgent}`,
          by: newAgent.slice(0, RUN_NAME_MAX),
        },
        warn,
      );
    } catch (error) {
      // another writer ended it first (no open run left): it is over either way; anything else is heard
      const why = error instanceof Error ? error.message : String(error);
      if (!why.startsWith('no open run of')) {
        warn(`once-upon: could not supersede ${old.name}: ${why}`);
      }
    }
  }
}

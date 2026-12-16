import { prKey } from '@once-upon-a-diff/terms/ids';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { bridge, type BridgeAnswer } from './bridge.ts';
import type { Listening, StatusMany } from '@once-upon-a-diff/contracts/types';
import type { PrRef, StoryStatus } from './tag-model.ts';

const MAX_PER_CALL = 200;

/** The statuses a status-many answer carries, kept by PR. */
function keepAnswer(results: Map<string, StoryStatus>, body: StatusMany) {
  for (const result of body.results) {
    results.set(prKey(result.repo as string, result.number as number), result);
  }
}

/** What the page knows: each PR's status ("owner/repo#n" -> a status-many result), who listens per repo, and whether the last look failed. */
export function createStatusBook({ onLooked }: { onLooked: () => void }) {
  const results = new Map<string, StoryStatus>();
  let listening: Record<string, Listening> = {}; // repo -> {ok, prompt, details, checkout}
  let failed = false;
  const keyOf = (pr: PrRef) => prKey(pr.repo, pr.number);

  /**
   * Looks up the PRs ({repo, number}) it doesn't know yet, or all of them with force, in one call.
   * Resolves to the bridge's answer ({ok: true} when there was nothing to ask).
   */
  async function look(
    prs: PrRef[],
    { force = false, signal }: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<Partial<BridgeAnswer<StatusMany>> & { ok: boolean }> {
    const need = prs.filter((pr) => force || !results.has(keyOf(pr))).slice(0, MAX_PER_CALL);
    if (!need.length) {
      return { ok: true };
    }
    const answer = await bridge.call(
      ROUTES.statusMany,
      { body: { prs: need.map(({ repo, number }) => ({ repo, number })) } },
      { signal },
    );
    failed = !answer.ok;
    if (answer.ok) {
      keepAnswer(results, answer.body);
      listening = { ...listening, ...(answer.body.listening || {}) };
    }
    onLooked();
    return answer;
  }

  return {
    results,
    look,
    resultOf: (pr: PrRef): StoryStatus | null => results.get(keyOf(pr)) || null,
    keep: (pr: PrRef, status: StoryStatus) => results.set(keyOf(pr), status),
    forget: (pr: PrRef) => results.delete(keyOf(pr)),
    known: () =>
      [...results.values()].filter(
        (result): result is StoryStatus & PrRef => !!result.repo && !!result.number,
      ),
    failed: () => failed,
    listening: () => listening,
    reset() {
      results.clear();
      failed = false;
      listening = {};
    },
  };
}

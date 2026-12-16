import { movesWith, type AgentEvent } from '../../records/agents/events.ts';

const runKey = (event: AgentEvent): string | null =>
  event.run ? `${event.id}/${event.run}` : null;

function runCardOf(event: AgentEvent): { key: string; card: string } | null {
  const key = runKey(event);
  return key && event.card ? { key, card: event.card } : null;
}

function finishOf(event: AgentEvent, sha: string, named: string | null | undefined): Finish {
  return {
    key: runKey(event),
    named: named ?? undefined,
    sha,
    done: event.state === 'done',
    when: Date.parse(event.at),
  };
}

/**
 * Each card's tip from the raw finish events (the folded registry keeps only a run's last result, and a rerun hides the
 * runs before it): a finish names its card, else it is the card of its own run's `start`. A run moved to another card (a
 * `card` event, `backlog drop --into`) takes its commit along, by the fold's rule: its start card is re-pointed, and a
 * finish that named the old card now names the new one. The newest done commit wins (a stopped or failed one only when the card has none), and a finish with no commit does not clear
 * an earlier one. The shas are as recorded (often short).
 */
export function recordedTips(events: AgentEvent[]): Map<string, string> {
  const runCard = new Map<string, string>();
  const finishes: Finish[] = [];
  for (const event of events) {
    const moved = runCardOf(event);
    if (event.op === 'start' && moved) {
      runCard.set(moved.key, moved.card);
    } else if (event.op === 'card' && moved) {
      moveRun(runCard, finishes, moved.key, moved.card);
    } else if (event.op === 'finish' && event.result?.commit) {
      finishes.push(finishOf(event, event.result.commit, event.result.card));
    }
  }
  return newestTips(finishes, runCard);
}

/** Each card's newest finish commit: a finish names its card, else it is the card of its own run's start. */
function newestTips(finishes: Finish[], runCard: Map<string, string>): Map<string, string> {
  const cardOf = (one: Finish) => one.named ?? (one.key ? runCard.get(one.key) : undefined);
  // a stopped or failed finish's commit (the sweep's) is phase evidence: it names the tip only for a card with no done commit
  const withDone = new Set(finishes.filter((one) => one.done).map(cardOf));
  const tips = new Map<string, { sha: string; when: number }>();
  for (const one of finishes) {
    const card = cardOf(one);
    if (
      card &&
      (one.done || !withDone.has(card)) &&
      one.when >= (tips.get(card)?.when ?? -Infinity)
    ) {
      tips.set(card, { sha: one.sha, when: one.when });
    }
  }
  return new Map([...tips].map(([card, tip]) => [card, tip.sha]));
}

interface Finish {
  key: string | null;
  named: string | undefined;
  sha: string;
  done: boolean;
  when: number;
}

/** A run moved to another card: a finish that named its old card now names the new one, and its start card is the new one. */
function moveRun(runCard: Map<string, string>, finishes: Finish[], key: string, card: string) {
  const from = runCard.get(key);
  for (const one of finishes) {
    if (one.key === key && movesWith(one.named, from)) {
      one.named = card;
    }
  }
  runCard.set(key, card);
}

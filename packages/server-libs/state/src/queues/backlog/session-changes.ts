/** The board with a session and the board without it, compared card by card (ADR-26): a session changes nothing about any card but its own row or card. */
import { isDeepStrictEqual } from 'node:util';

/** What the comparison reads of a board card: its id and sessions, and every other field as the board built it. */
export type ComparedCard = { id: string; sessions: { id: string }[] } & Record<string, unknown>;

/** A card as the other board must show it: its sessions without `session`, and its click target and Build story only while another session is there. */
function withoutSession(card: ComparedCard, session: string): Record<string, unknown> {
  const { sessions, focus_session: focus, can_focus: canFocus, build, ...rest } = card;
  const others = sessions.filter((one) => one.id !== session);
  return others.length
    ? { ...rest, sessions: others, focus_session: focus, can_focus: canFocus, build }
    : { ...rest, sessions: [] };
}

/**
 * A session changes nothing about any card but its own row or card: the board built with the session and the board built with the
 * session removed have the same cards, and each card that is not the session's own (the card of the session alone) is the same in
 * every field, its column, line and since included. The click target and Build story are compared only while another session is on
 * the card. `withSession` and `without` are the two boards' cards.
 */
export function sessionChangesNothingProblems(input: {
  withSession: ComparedCard[];
  without: ComparedCard[];
  session: string;
}): string[] {
  const { withSession, without, session } = input;
  const isOwn = (card: ComparedCard) =>
    card.kind === 'session' && card.sessions.length === 1 && card.sessions[0].id === session;
  const mine = withSession.filter((card) => !isOwn(card));
  const short = session.slice(0, 8);
  const missing = without
    .filter((card) => !mine.some((one) => one.id === card.id))
    .map((card) => `card ${card.id} is gone from the board with session ${short}`);
  const extra = mine
    .filter((card) => !without.some((one) => one.id === card.id))
    .map((card) => `card ${card.id} is on the board only with session ${short}`);
  const differing = mine.flatMap((card) => {
    const base = without.find((one) => one.id === card.id);
    if (!base) {
      return [];
    }
    const now = withoutSession(card, session);
    const before = withoutSession(base, session);
    const fields = [...new Set([...Object.keys(now), ...Object.keys(before)])].filter(
      (key) => !isDeepStrictEqual(now[key], before[key]),
    );
    return fields.length
      ? [`card ${card.id} differs with session ${short} in ${fields.join(', ')}`]
      : [];
  });
  return [...missing, ...extra, ...differing];
}

/** A session a finished run placed on a card is `listed` there: shown, but it has no say in the card's column. */

/** Whether a session on a card has a say in its column: not one a finished run placed there. */
export function decidesColumn(session: { listed?: true }): boolean {
  return !session.listed;
}

/** The sessions a card reads its focus, line and detail from: the ones that decide its column, else the listed ones when there are no others. */
export function speakingSessions<T extends { listed?: true }>(sessions: T[]): T[] {
  const deciding = sessions.filter(decidesColumn);
  return deciding.length ? deciding : sessions;
}

/** The sessions with the ones that decide a card's column first, then the listed ones, each in their own order. */
export function decidingFirst<T extends { listed?: true }>(sessions: T[]): T[] {
  return [...sessions.filter(decidesColumn), ...sessions.filter((one) => !decidesColumn(one))];
}

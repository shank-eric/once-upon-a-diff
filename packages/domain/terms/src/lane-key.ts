/** The short name of a lane key: the repo's name for "owner/name", else the key as it is. */
export const shortLane = (key: string): string => key.slice(key.indexOf('/') + 1);

/** Whether two lane keys (or a key and a repo) are the same lane. */
export const sameLaneKey = (first: string, second: string): boolean =>
  first.toLowerCase() === second.toLowerCase();

/** The distinct keys, the first spelling of each. */
const distinct = (keys: Iterable<string>): string[] => {
  const seen = new Map<string, string>();
  for (const key of keys) {
    if (!seen.has(key.toLowerCase())) {
      seen.set(key.toLowerCase(), key);
    }
  }
  return [...seen.values()];
};

export function laneLabels(keys: Iterable<string>): Map<string, string> {
  const all = [...new Set(keys)];
  const canonical = new Map(distinct(all).map((key) => [key.toLowerCase(), key]));
  const counts = new Map<string, number>();
  for (const key of canonical.values()) {
    const short = shortLane(key).toLowerCase();
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  return new Map(
    all.map((key) => {
      const short = shortLane(key);
      const whole = !short || (counts.get(short.toLowerCase()) ?? 0) > 1;
      return [key, whole ? (canonical.get(key.toLowerCase()) ?? key) : short];
    }),
  );
}

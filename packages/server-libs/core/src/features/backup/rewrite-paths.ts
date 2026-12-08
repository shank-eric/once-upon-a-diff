/*
 * Path rewriting for a restore onto another machine: a string value that is a path under an old folder (or is that folder)
 * becomes the same path under the new one. Only whole string values are looked at, never keys and never text that merely
 * mentions a path. A jsonl line that does not parse is kept byte for byte.
 */
export interface PathMap {
  from: string;
  to: string;
}

const under = (value: string, from: string): boolean =>
  value === from || value.startsWith(`${from}/`);

/** The longest `from` first, so `/Users/a/.once-upon` wins over `/Users/a`. */
export const sortedMaps = (maps: PathMap[]): PathMap[] =>
  maps
    .filter((map) => map.from && map.from !== map.to)
    .sort((first, second) => second.from.length - first.from.length);

/** `value` with every string in it rewritten; `count` is how many were. */
export function rewriteValue(value: unknown, maps: PathMap[], tally = { count: 0 }): unknown {
  if (typeof value === 'string') {
    const map = maps.find((candidate) => under(value, candidate.from));
    if (!map) {
      return value;
    }
    tally.count += 1;
    return map.to + value.slice(map.from.length);
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteValue(item, maps, tally));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewriteValue(item, maps, tally)]),
    );
  }
  return value;
}

/** A file's text rewritten (json, or jsonl by line) with how many values changed; text with nothing to change comes back as it was. */
export function rewriteText(
  text: string,
  jsonl: boolean,
  maps: PathMap[],
): { text: string; count: number } {
  const tally = { count: 0 };
  if (!maps.length) {
    return { text, count: 0 };
  }
  if (!jsonl) {
    try {
      const rewritten = rewriteValue(JSON.parse(text), maps, tally);
      return tally.count
        ? { text: `${JSON.stringify(rewritten, null, 2)}\n`, count: tally.count }
        : { text, count: 0 };
    } catch {
      return { text, count: 0 };
    }
  }
  const lines = text.split('\n').map((line) => {
    const before = tally.count;
    try {
      const rewritten = rewriteValue(JSON.parse(line), maps, tally);
      return tally.count > before ? JSON.stringify(rewritten) : line;
    } catch {
      return line;
    }
  });
  return { text: lines.join('\n'), count: tally.count };
}

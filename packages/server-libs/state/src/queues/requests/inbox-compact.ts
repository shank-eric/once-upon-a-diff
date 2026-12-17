/* A consumer's cursor is a byte offset into this file, so the plan says where an old offset lands in the new file. */

const DROPPED = new Set(['read', 'position', 'build_request', 'build_done']);

/** Whether the line is one of the dropped types. */
function expired(line: string): boolean {
  try {
    const value = JSON.parse(line) as { type?: unknown };
    return typeof value.type === 'string' && DROPPED.has(value.type);
  } catch {
    return false;
  }
}

export function compactInboxText(whole: string): {
  text: string;
  removed: number;
  remap: (offset: number) => number;
} {
  const lines = whole.split('\n');
  lines.pop(); // the text ends with a newline: whole lines only
  const kept: string[] = [];
  // for each old line start, the new offset there
  const starts: { old: number; fresh: number }[] = [];
  let old = 0;
  let fresh = 0;
  let removed = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1;
    starts.push({ old, fresh });
    if (expired(line)) {
      removed++;
    } else {
      kept.push(line + '\n');
      fresh += size;
    }
    old += size;
  }
  // an offset past the text (lines appended during the rewrite) keeps its distance from the end
  const remap = (offset: number): number => {
    if (offset >= old) {
      return fresh + (offset - old);
    }
    let found = starts.length ? starts[0] : { old: 0, fresh: 0 };
    for (const start of starts) {
      if (start.old > offset) {
        break;
      }
      found = start;
    }
    return found.fresh;
  };
  return { text: kept.join(''), removed, remap };
}

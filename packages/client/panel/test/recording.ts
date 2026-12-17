import { diff } from 'node:util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A panel recording: step 1 whole, each later step as hunks against the step before: `@@ 24 same, -1 +2 @@` is 24 unchanged lines since the last hunk (or the top), then 1 `-` line and 2 `+` lines. */
const stepsOf = (text: string) => text.split(/\n(?=### )/);
const labeled = (step: string) => step.startsWith('### ');
const bodyOf = (step: string) => step.split('\n').slice(labeled(step) ? 1 : 0);
const mark = (kind: number) => (kind === 1 ? '-' : '+');
const HUNK = /^@@ (\d+) same, -(\d+) \+(\d+) @@$/;

function hunks(before: string[], after: string[]): string[] {
  const out: string[] = [];
  let same = 0;
  let [gone, put]: string[][] = [[], []];
  const flush = () => {
    if (gone.length || put.length) {
      out.push(`@@ ${same} same, -${gone.length} +${put.length} @@`, ...gone, ...put);
      [same, gone, put] = [0, [], []];
    }
  };
  for (const [kind, line] of diff(before, after)) {
    if (kind === 0) {
      flush();
      same++;
    } else {
      (kind === 1 ? gone : put).push(`${mark(kind)}${line}`);
    }
  }
  flush();
  return out;
}

export function pack(text: string): string {
  const steps = stepsOf(text);
  return steps
    .map((step, index) =>
      index === 0
        ? step
        : `${[step.split('\n')[0], ...hunks(bodyOf(steps[index - 1]), bodyOf(step))].join('\n')}\n`,
    )
    .join('\n');
}

function applyHunk(before: string[], done: number, lines: string[]) {
  const [same, removed, added] = (HUNK.exec(lines[0]) ?? []).slice(1).map(Number);
  const gone = lines.slice(1, 1 + removed);
  const put = lines.slice(1 + removed, 1 + removed + added);
  const from = done + same;
  const fits =
    gone.length === removed &&
    put.length === added &&
    gone.every((line, i) => line === `-${before[from + i]}`) &&
    put.every((line) => line.startsWith('+'));
  if (!fits) {
    throw new Error(`the hunk "${lines[0]}" does not fit the step before (${done} lines in)`);
  }
  const text = [...before.slice(done, from), ...put.map((line) => line.slice(1))];
  return { text, next: from + removed, used: 1 + removed + added };
}

/** The full text of each step, label included; throws when a step does not fit the step before or has text left over. */
export function unpack(name: string, recording: string): string[] {
  const [first, ...rest] = stepsOf(recording);
  const full = [first];
  rest.forEach((step, index) => {
    const [label, ...lines] = step.split('\n');
    const before = bodyOf(full[index]);
    const body: string[] = [];
    let done = 0;
    try {
      let pos = 0;
      for (; pos < lines.length - 1;) {
        const hunk = applyHunk(before, done, lines.slice(pos));
        body.push(...hunk.text);
        [done, pos] = [hunk.next, pos + hunk.used];
      }
      if (lines[pos] !== '') {
        throw new Error('text left over after the last hunk');
      }
    } catch (error) {
      const why = (error as Error).message;
      throw new Error(
        `${name} step ${index + 2} (${label}): damaged recording, ${why}; re-record with UPDATE_SNAPSHOTS=1`,
      );
    }
    full.push([label, ...body, ...before.slice(done)].join('\n'));
  });
  return full;
}

/** Null when `actual` is the recording's full text, else which step differs and its first changed lines (- recorded, + now). */
export function mismatch(name: string, recording: string, actual: string): string | null {
  const want = unpack(name, recording);
  const got = stepsOf(actual);
  for (let index = 0; index < Math.max(want.length, got.length); index++) {
    if (want[index] === got[index]) {
      continue;
    }
    const changes = diff((want[index] ?? '').split('\n'), (got[index] ?? '').split('\n'));
    const first = changes.findIndex(([kind]) => kind !== 0);
    const shown = changes
      .filter(([kind]) => kind)
      .slice(0, 12)
      .map(([kind, line]) => `  ${mark(kind)} ${line}`);
    const top = (want[index] ?? got[index]).split('\n')[0];
    const label = labeled(top) ? ` (${top.slice(4)})` : '';
    return `${name} step ${index + 1} changed${label}, first changed lines from line ${first + 1} (- recorded, + now):\n${shown.join('\n')}`;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, step] = process.argv.slice(2);
  console.log(unpack(file, readFileSync(file, 'utf8'))[Number(step) - 1]);
}

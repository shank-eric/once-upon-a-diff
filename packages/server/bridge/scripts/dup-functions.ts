/*
 * Duplicate functions: the same function written twice under different names (parameters, locals and the function's own name
 * renamed, types dropped, literals and the names it calls kept). Whole repo, warn-only: it always exits 0. Counts feed Readability
 * review; a group is a candidate for one shared function, not a failure.
 *
 *   yarn dup:functions [--min N] [--json]     groups of 2+ copies across 2+ files, biggest first
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shapesOf, type Shape } from './lib/function-shape.ts';

/** A function this small is a one-liner or a wrapper: too short to say it was copied. */
export const MIN_NODES = 20;

const SKIPPED_FOLDERS = new Set([
  'node_modules',
  'vendor',
  'test',
  'tests',
  'test-kit',
  '.wxt',
  '.output',
  'dist',
  'build',
  'coverage',
]);

/** Every source `.ts` under the given folders (tests, declarations, vendored and built folders left out), repo-relative. */
function sourceFiles(root: string, dir: string): string[] {
  if (!existsSync(path.join(root, dir))) {
    return [];
  }
  const out: string[] = [];
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const here = `${dir}/${entry.name}`;
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) {
      out.push(...sourceFiles(root, here));
    } else if (/\.ts$/.test(entry.name) && !/\.(d|test)\.ts$/.test(entry.name)) {
      out.push(here);
    }
  }
  return out.sort();
}

export interface Copy extends Shape {
  file: string;
}

export interface Group {
  nodes: number;
  copies: Copy[];
}

export interface Result {
  groups: Group[];
  copies: number;
}

const contains = (outer: Copy, inner: Copy): boolean =>
  outer.file === inner.file &&
  outer.start <= inner.start &&
  inner.end <= outer.end &&
  (outer.start < inner.start || inner.end < outer.end);

/** The most code repeated first: a group's size times its copies. */
const byWeight = (one: Group, two: Group): number =>
  two.nodes * two.copies.length - one.nodes * one.copies.length;

/** The groups of same-shape functions under `root` that span 2+ files. */
export function duplicateFunctions(root: string, minNodes = MIN_NODES): Result {
  const byHash = new Map<string, Copy[]>();
  for (const file of [...sourceFiles(root, 'packages'), ...sourceFiles(root, 'scripts')]) {
    for (const shape of shapesOf(file, readFileSync(path.join(root, file), 'utf8'), minNodes)) {
      byHash.set(shape.hash, [...(byHash.get(shape.hash) ?? []), { ...shape, file }]);
    }
  }
  const groups: Group[] = [...byHash.values()]
    .filter((copies) => new Set(copies.map((copy) => copy.file)).size > 1)
    .map((copies) => ({ nodes: copies[0]!.nodes, copies }));
  // a function inside a copied function is copied with it: keep the outer group only, when one outer group holds every copy
  const kept: Group[] = [];
  for (const group of groups.sort((one, two) => two.nodes - one.nodes)) {
    const insideKept = kept.some((other) =>
      group.copies.every((copy) => other.copies.some((outer) => contains(outer, copy))),
    );
    if (!insideKept) {
      kept.push(group);
    }
  }
  kept.sort(byWeight);
  return { groups: kept, copies: kept.reduce((sum, group) => sum + group.copies.length, 0) };
}

export function report({ groups, copies }: Result): string {
  return [
    ...groups.map(
      (group) =>
        `${group.copies.length} copies, ${group.nodes} nodes: ` +
        group.copies.map((copy) => `${copy.file}:${copy.line} ${copy.name}`).join(', '),
    ),
    `duplicate functions: ${groups.length} groups / ${copies} copies`,
  ].join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  const min = args.indexOf('--min');
  const minNodes = min === -1 ? MIN_NODES : Number(args[min + 1]);
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const result = duplicateFunctions(root, Number.isFinite(minNodes) ? minNodes : MIN_NODES);
  console.log(args.includes('--json') ? JSON.stringify(result, null, 2) : report(result));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}

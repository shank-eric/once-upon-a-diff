/*
 * Duplicate functions (scripts/dup-functions.ts): the same function under other names groups across files; a different body, a
 * different literal, a copy below the size floor, and a copy inside one file do not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { duplicateFunctions, report } from '../scripts/dup-functions.ts';
import { shapesOf } from '../scripts/lib/function-shape.ts';

function repo(files: Record<string, string>): string {
  const root = tmp('dup-functions');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const BODY = (items: string, out: string, item: string, label: string): string => `
  const ${out}: string[] = [];
  for (const ${item} of ${items}) {
    if (${item}.kind === 'story' && ${item}.size > 3) {
      ${out}.push(\`${label}\${${item}.name}\`);
    } else if (${item}.kind === 'draft') {
      ${out}.push(String(${item}.size));
    }
  }
  return ${out}.sort();
`;

test('two renamed copies group, whatever their names and types', () => {
  const root = repo({
    'packages/a/one/src/x.ts': `export function listNames(rows: Row[]): string[] {${BODY('rows', 'names', 'row', 'story: ')}}`,
    'packages/b/two/src/y.ts': `export const collect = (all: Array<Item>) => {${BODY('all', 'found', 'it', 'story: ')}};`,
  });
  const { groups, copies } = duplicateFunctions(root, 20);
  assert.equal(groups.length, 1);
  assert.equal(copies, 2);
  const text = report({ groups, copies });
  assert.match(text, /packages\/a\/one\/src\/x\.ts:1 listNames/);
  assert.match(text, /packages\/b\/two\/src\/y\.ts:1 collect/);
  assert.match(text, /duplicate functions: 1 groups \/ 2 copies/);
});

test('a different body, a different literal or a different property is not a copy', () => {
  const same = BODY('rows', 'names', 'row', 'story: ');
  const root = repo({
    'packages/a/one/src/x.ts': `export function f(rows: Row[]) {${same}}`,
    'packages/b/two/src/y.ts': `export function g(rows: Row[]) {${BODY('rows', 'names', 'row', 'draft: ')}}`,
    'packages/c/three/src/z.ts': `export function h(rows: Row[]) {${same.replace('.size > 3', '.size > 4')}}`,
    'packages/d/four/src/w.ts': `export function k(rows: Row[]) {${same.replace("kind === 'draft'", "type === 'draft'")}}`,
    'packages/e/five/src/v.ts':
      'export function m(a: number[]) { let total = 0; for (const n of a) { total += n * 2; } return total; }',
  });
  assert.equal(duplicateFunctions(root, 20).groups.length, 0);
});

test('a copy below the size floor, one in a single file, or in a test is not reported', () => {
  const small = 'export function s(a: number, b: number) { return a + b; }';
  const root = repo({
    'packages/a/one/src/x.ts': small,
    'packages/b/two/src/y.ts': small.replace('s(', 't('),
    'packages/c/three/src/same.ts': `export function p(rows: Row[]) {${BODY('rows', 'n', 'r', 'a')}}\nexport function q(all: Row[]) {${BODY('all', 'm', 'i', 'a')}}`,
    'packages/d/four/test/t.ts': `export function p(rows: Row[]) {${BODY('rows', 'n', 'r', 'a')}}`,
    'packages/e/five/src/t.test.ts': `export function p(rows: Row[]) {${BODY('rows', 'n', 'r', 'a')}}`,
  });
  assert.equal(duplicateFunctions(root, 20).groups.length, 0);
});

test('a function nested in a copied function is not listed again', () => {
  const nested = (name: string, rows: string) =>
    `export function ${name}(${rows}: Row[]) { const inner = (all: Row[]) => {${BODY('all', 'out', 'it', 'story: ')}}; return inner(${rows}); }`;
  const root = repo({
    'packages/a/one/src/x.ts': nested('one', 'a'),
    'packages/b/two/src/y.ts': nested('two', 'b'),
  });
  const { groups } = duplicateFunctions(root, 20);
  assert.equal(groups.length, 1);
  assert.ok(groups[0]!.copies.every((copy) => copy.name === 'one' || copy.name === 'two'));
});

/** The hash of the first function in `code`, at no size floor. */
const hashOf = (code: string): string => shapesOf('x.ts', code, 0)[0]!.hash;

const differs = (one: string, other: string): void => {
  assert.notEqual(hashOf(one), hashOf(other), `${one}  vs  ${other}`);
};

test('a different regex or bigint literal is not the same shape', () => {
  differs('function f(s) { return /^a+$/.test(s); }', 'function f(s) { return /^b+$/.test(s); }');
  differs('function f() { return 10n; }', 'function f() { return 20n; }');
});

test('a different shorthand property name is not the same shape', () => {
  differs('function f(kept) { return { kept }; }', 'function f(dropped) { return { dropped }; }');
});

test('async on a nested function is part of its shape', () => {
  differs(
    'function f(rows) { return rows.map(async (row) => load(row)); }',
    'function f(rows) { return rows.map((row) => load(row)); }',
  );
});

test('a different #private name is not the same shape', () => {
  differs('class A { m() { return this.#a; } }', 'class A { m() { return this.#b; } }');
});

test('an access or static modifier does not change its shape', () => {
  assert.equal(
    hashOf('class A { m() { return 1; } }'),
    hashOf('class A { public static m() { return 1; } }'),
  );
});

test('a function nested in two different copied functions is still reported where it matches across them', () => {
  const inner = (all: string) =>
    `const inner = (${all}: Row[]) => {${BODY(all, 'out', 'it', 'story: ')}};`;
  const outer = (name: string, extra: string) =>
    `export function ${name}(rows: Row[]) { ${inner('all')} ${extra} return inner(rows); }`;
  const extraA =
    'const a1 = rows.length + 1; const a2 = a1 * 2; const a3 = [a1, a2, rows]; log(a3);';
  const extraB = 'const b1 = rows.length - 1; while (b1 > 0) { sink(b1); } emit(rows, b1);';
  const root = repo({
    'packages/a/one/src/a.ts': outer('a', extraA),
    'packages/c/three/src/c.ts': outer('c', extraA),
    'packages/b/two/src/b.ts': outer('b', extraB),
    'packages/d/four/src/d.ts': outer('d', extraB),
  });
  const { groups } = duplicateFunctions(root, 20);
  assert.equal(groups.length, 3);
  assert.ok(groups.some((group) => group.copies.some((copy) => copy.name === 'inner')));
});

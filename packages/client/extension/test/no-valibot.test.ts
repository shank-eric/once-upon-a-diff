import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * The extension's bundle must not carry Valibot: the route table and the client are all it takes from the contracts package
 * package, and the request schemas are the bridge's. This walks the files the extension's entrypoints load (their
 * runtime imports, so `import type` is skipped, since it is erased) and fails if one reaches valibot or schemas.ts.
 */
const ROOT = path.join(import.meta.dirname, '../../../..');
const ENTRYPOINTS = ['background.ts', 'content.ts', 'options/main.ts'].map((file) =>
  path.join(ROOT, 'packages/client/extension/src/entrypoints', file),
);

const IMPORT_RE =
  /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/gm;

function runtimeSpecifiers(code: string): string[] {
  return [...code.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(IMPORT_RE)]
    .filter(([, typeOnly]) => !typeOnly)
    .map(([, , staticSpecifier, dynamicSpecifier]) => staticSpecifier ?? dynamicSpecifier);
}

function resolve(from: string, specifier: string): string | null {
  if (specifier.startsWith('.')) {
    return path.resolve(path.dirname(from), specifier);
  }
  if (!specifier.startsWith('@once-upon-a-diff/')) {
    return null;
  }
  return fileURLToPath(import.meta.resolve(specifier));
}

test('the import reader sees static, re-export, bare and dynamic imports, and skips import type', () => {
  const code = [
    "import { a } from 'one';",
    "export * from 'two';",
    "import 'three';",
    "const four = await import('four');",
    "import type { b } from 'five';",
    "import { type c } from 'six';",
  ].join('\n');
  assert.deepEqual(runtimeSpecifiers(code), ['one', 'two', 'three', 'four', 'six']);
});

test('no file the extension loads at run time imports valibot or the request schemas', () => {
  const seen = new Set<string>();
  const queue = [...ENTRYPOINTS];
  const bad: string[] = [];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    for (const specifier of runtimeSpecifiers(readFileSync(file, 'utf8'))) {
      if (specifier === 'valibot' || /(^|\/)schemas(\.ts)?$/.test(specifier)) {
        bad.push(`${path.relative(ROOT, file)} imports ${specifier}`);
        continue;
      }
      const next = resolve(file, specifier);
      if (next) {
        queue.push(next);
      }
    }
  }
  assert.ok(seen.size > 150, `the walk reached the extension's code (${seen.size} files)`);
  assert.deepEqual(bad, []);
});

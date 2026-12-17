/*
 * Probes for guards/long-comment (configs/eslint.guards.mjs): a comment over 3 lines is flagged in src and the board's public
 * folder, own-line comments on consecutive lines count as one, and tests and fixtures are off. Each case lints a snippet as if it sat in a folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });
const SRC = 'packages/server-libs/state/src/records/probe.ts';

const longComments = async (filePath: string, code: string): Promise<string[]> => {
  const [result] = await eslint.lintText(code, { filePath: `${ROOT}${filePath}` });
  return result.messages
    .filter((message) => message.ruleId === 'guards/long-comment')
    .map((message) => `${message.line}-${message.endLine}`);
};

test('a block comment of 3 lines passes and one of 4 is flagged', async () => {
  assert.deepEqual(await longComments(SRC, '/*\n * a\n */\nexport const x = 1;\n'), []);
  assert.deepEqual(await longComments(SRC, '/*\n * a\n * b\n */\nexport const x = 1;\n'), ['1-4']);
});

test('a run of 4 // lines is flagged, 3 pass', async () => {
  assert.deepEqual(await longComments(SRC, '// a\n// b\n// c\nexport const x = 1;\n'), []);
  assert.deepEqual(await longComments(SRC, '// a\n// b\n// c\n// d\nexport const x = 1;\n'), [
    '1-4',
  ]);
});

test('a // run split by a blank line, code or a trailing comment is counted by its parts', async () => {
  assert.deepEqual(
    await longComments(SRC, '// a\n// b\n// c\n\n// d\n// e\nexport const x = 1;\n'),
    [],
  );
  assert.deepEqual(
    await longComments(SRC, '// a\n// b\nconst y = 1;\n// c\n// d\nexport const x = y;\n'),
    [],
  );
  assert.deepEqual(
    await longComments(SRC, 'const y = 1; // a\n// b\n// c\n// d\nexport const x = y;\n'),
    [],
  );
});

test('own-line comments on consecutive lines are one run whatever their kind', async () => {
  const tail = 'export const x = 1;\n';
  assert.deepEqual(await longComments(SRC, '/* a */\n// b\n// c\n// d\n' + tail), ['1-4']);
  assert.deepEqual(await longComments(SRC, '/* a */\n/* b */\n/* c */\n/* d */\n' + tail), ['1-4']);
  assert.deepEqual(await longComments(SRC, '/**\n * a\n */\n/**\n * b\n */\n' + tail), ['1-6']);
  assert.deepEqual(await longComments(SRC, '/* a */\n\n/* b */\n// c\n// d\n' + tail), []);
});

test('a comment in a test or fixture file is ignored, one in the board public folder is flagged', async () => {
  const long = '// a\n// b\n// c\n// d\nexport const x = 1;\n';
  assert.deepEqual(await longComments('packages/server-libs/state/test/probe.test.ts', long), []);
  assert.deepEqual(await longComments('packages/server/bridge/test/fixtures/probe.ts', long), []);
  assert.deepEqual(await longComments('packages/client/web/public/probe.js', long), ['1-4']);
});

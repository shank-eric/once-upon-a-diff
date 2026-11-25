/*
 * GitHub's API shape lives in adapters/src/github/: its REST paths, GraphQL queries, field names and enums. Everything
 * above it calls `github` (foundation/gh.ts) and gets our own types (adapters/src/host-types.ts), so a second host would
 * be another implementation of those calls. This scans the server side's source (the engine, the apps, the shell and
 * domain, never tests) for a `repos/` path, `graphql`, `gh api` or one of GitHub's field names, and prints file:line.
 *
 * Out of scope, on purpose: the panel's copy-as-gh script (`packages/client/panel/src/drafts/review-script.ts`, text the
 * user runs, not a bridge call), `skills/once-upon/bin/*.sh` (run by the author agent) and the editor skill's `repos/`
 * folder of profiles. The readers of pr.json (publishing/publish.ts, stories/meta.ts) read the file the skill writes with
 * `gh pr view --json`: not a gh call, so the `headRefOid` and `author.login` they name are theirs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const SKIP_DIRS = new Set(['node_modules', 'test', 'dist']);
/** Where the server side's code is: each package's src, and the shell's bin. */
const ROOTS = [
  ...['server-libs', 'server', 'domain'].flatMap((group) =>
    readdirSync(path.join(REPO, 'packages', group)).map((name) => `packages/${group}/${name}/src`),
  ),
  'packages/server/bridge/bin',
].filter(
  (root) => !root.startsWith('packages/server-libs/adapters/') && existsSync(path.join(REPO, root)),
);

/** A path of the REST API, GraphQL, or a `gh api` call. */
const API_WORDS = /(^|['"`\s(])repos\/|api\.github\.com|graphql|gh api/i;
/** GitHub's own names for things: ours are in host-types.ts. */
const FIELD_NAMES =
  /\b(html_url|ahead_by|headRefOid|nameWithOwner|mergeStateStatus|statusCheckRollup|reviewThreads|latestOpinionatedReviews|branchProtectionRule)\b/;
/** The readers of pr.json: a file the skill writes, so GitHub's field names in it are not a gh call's. */
const PR_JSON_READERS = new Set([
  'packages/server-libs/core/src/features/publishing/publish.ts',
  'packages/server-libs/stories/src/meta.ts',
  'packages/server-libs/stories/src/story-brief.ts',
  'packages/server-libs/stories/src/story-tool.ts',
]);

/** The lines of this text that say GitHub's API shape (1-based), the field names only when `fieldNames`. */
export function shapeLines(text: string, fieldNames = true): number[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      API_WORDS.test(line) || (fieldNames && FIELD_NAMES.test(line)) ? [index + 1] : [],
    );
}

function sourcesUnder(dir: string): string[] {
  return readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) {
      return [];
    }
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      return sourcesUnder(rel);
    }
    return /\.(?:ts|mts|mjs)$/.test(entry.name) ? [rel] : [];
  });
}

test('nothing above adapters says repos/, graphql or a GitHub field name', () => {
  const hits = ROOTS.flatMap((root) => sourcesUnder(root)).flatMap((file) =>
    shapeLines(readFileSync(path.join(REPO, file), 'utf8'), !PR_JSON_READERS.has(file)).map(
      (line) => `${file}:${line}`,
    ),
  );
  assert.deepEqual(
    hits,
    [],
    'GitHub’s API shape belongs in adapters/src/github/ (a domain call there)',
  );
});

test('the scan sees a path, a query, a gh api call or a field name added back', () => {
  assert.deepEqual(shapeLines('const url = `repos/${repo}/pulls/${n}`;'), [1]);
  assert.deepEqual(shapeLines('const q = "query { viewer { login } } // graphql"'), [1]);
  assert.deepEqual(shapeLines('// runs gh api user'), [1]);
  assert.deepEqual(shapeLines('fetch(`https://api.github.com/repos/${r}`)'), [1]);
  assert.deepEqual(shapeLines('const sha = pull.headRefOid;'), [1]);
  assert.deepEqual(shapeLines('const sha = pull.headRefOid;', false), []);
  assert.deepEqual(shapeLines("join('skills/once-upon-editor/repos/x.md')"), []);
});

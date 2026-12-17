/**
 * The lint ratchet's rules (scripts/lint-ratchet-core.ts, pure: no eslint run, no git) and its allow file
 * (configs/lint-ratchet.allow.json). A file over its count fails, a new file allows zero, --update only lowers, a rename keeps its
 * counts, a stale entry fails only for a touched file, and a new eslint-disable of a readability rule fails.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ERROR_RULES,
  RATCHET_RULES,
  READABILITY_RULES,
  bannedDisables,
  carryRenames,
  countByFile,
  lowered,
  missingBaseProblem,
  overCounts,
  parseNameStatus,
  raises,
  sortCounts,
  splitExisting,
  staleEntries,
  staleScope,
} from '../../../../scripts/lint-ratchet-core.ts';
import { ROOT } from './script-helpers.ts';

const msg = (ruleId: string, severity = 1) => ({
  ruleId,
  severity,
  line: 1,
  column: 1,
  message: 'm',
});

test('countByFile counts readability rules at warn in tracked files, and leaves errors to errorLines', () => {
  const results = [
    {
      filePath: '/r/a.ts',
      messages: [
        msg('max-lines'),
        msg('max-lines'),
        msg('max-params'),
        msg('complexity', 2),
        msg('no-negated-condition'),
        msg('quotes'),
      ],
    },
    { filePath: '/r/ignored.ts', messages: [msg('max-lines')] },
  ];
  const counts = countByFile(results, '/r', new Set(['a.ts']));
  assert.deepEqual(counts, {
    'a.ts': { 'max-lines': 2, 'max-params': 1, 'no-negated-condition': 1 },
  });
  assert.deepEqual(
    overCounts(counts, { 'a.ts': { 'max-lines': 2, 'max-params': 1 } }).map((row) => row.rule),
    ['no-negated-condition'],
  );
  assert.deepEqual(countByFile(results, '/r', new Set(['a.ts']), RATCHET_RULES), {
    'a.ts': { 'max-lines': 2, 'max-params': 1 },
  });
});

test('an inline config naming a readability rule after another rule is banned', () => {
  const inline = '/* ' + 'eslint quotes: off, no-negated-condition: warn */';
  const diff = ['+++ b/packages/x/src/a.ts', `+${inline}`].join('\n');
  assert.equal(bannedDisables(diff).length, 1);
});

test('a file over its count fails, one at or under passes, a new file or rule allows zero', () => {
  const allowed = { 'a.ts': { complexity: 2 } };
  const actual = {
    'a.ts': { complexity: 3 },
    'b.ts': { 'max-depth': 1 },
    'c.ts': { complexity: 1 },
  };
  assert.deepEqual(
    overCounts(actual, allowed).map((row) => `${row.file} ${row.rule} ${row.count}>${row.limit}`),
    ['a.ts complexity 3>2', 'b.ts max-depth 1>0', 'c.ts complexity 1>0'],
  );
  assert.deepEqual(overCounts({ 'a.ts': { complexity: 2 } }, allowed), []);
  assert.deepEqual(overCounts(actual, allowed, new Set(['a.ts'])).length, 1);
});

test('--update lowers and drops zero entries, and refuses a raise', () => {
  const allowed = { 'a.ts': { complexity: 3, 'max-params': 1 }, 'b.ts': { complexity: 1 } };
  const result = lowered(
    { 'a.ts': { complexity: 2 }, 'b.ts': { complexity: 2 }, 'c.ts': { complexity: 1 } },
    allowed,
    null,
  );
  assert.deepEqual(result.next, { 'a.ts': { complexity: 2 }, 'b.ts': { complexity: 1 } });
  assert.deepEqual(result.refused.map((row) => row.file).sort(), ['b.ts', 'c.ts']);
});

test('--update with files leaves the entries of other files alone', () => {
  const allowed = { 'a.ts': { complexity: 3 }, 'b.ts': { complexity: 3 } };
  const { next } = lowered({}, allowed, new Set(['a.ts']));
  assert.deepEqual(next, { 'b.ts': { complexity: 3 } });
});

test('a renamed file keeps its counts, and a rename that got worse fails', () => {
  const { renames } = parseNameStatus('R095\told.ts\tnew.ts\nM\tother.ts\nD\tgone.ts\n');
  const allowed = carryRenames({ 'old.ts': { complexity: 2 } }, renames);
  assert.deepEqual(allowed, { 'new.ts': { complexity: 2 } });
  assert.equal(overCounts({ 'new.ts': { complexity: 2 } }, allowed).length, 0);
  assert.equal(overCounts({ 'new.ts': { complexity: 3 } }, allowed).length, 1);
  assert.equal(raises(allowed, { 'new.ts': { complexity: 2 } }).length, 0);
});

test('a stale entry fails only for a file in scope (touched, given, or deleted)', () => {
  const allowed = {
    'a.ts': { complexity: 2 },
    'b.ts': { complexity: 2 },
    'gone.ts': { complexity: 1 },
  };
  const actual = { 'a.ts': { complexity: 1 }, 'b.ts': { complexity: 1 } };
  const { touched } = parseNameStatus('M\ta.ts\nD\tgone.ts\n');
  assert.deepEqual(
    staleEntries(actual, allowed, touched).map((row) => row.file),
    ['a.ts', 'gone.ts'],
  );
  assert.deepEqual(staleEntries(actual, allowed, new Set()), []);
});

test('an allowance raised, added for a file, or added for a rule against the base fails', () => {
  const base = { 'a.ts': { complexity: 2 } };
  assert.deepEqual(raises(base, { 'a.ts': { complexity: 1 } }), []);
  assert.equal(raises(base, { 'a.ts': { complexity: 3 } }).length, 1);
  assert.equal(raises(base, { 'a.ts': { complexity: 2 }, 'b.ts': { complexity: 1 } }).length, 1);
  assert.equal(raises(base, { 'a.ts': { complexity: 2, 'max-depth': 1 } }).length, 1);
});

test('an inline config naming a readability rule in quotes is banned', () => {
  const dis = '/* ' + 'eslint ';
  for (const quote of ['"', "'"]) {
    const line = `+${dis}${quote}guards/long-comment${quote}: ${quote}off${quote} */`;
    assert.equal(bannedDisables(['+++ b/packages/x/src/a.ts', line].join('\n')).length, 1);
  }
  assert.equal(
    bannedDisables(['+++ b/packages/x/src/a.ts', `+${dis}"quotes": "off" */`].join('\n')).length,
    0,
  );
});

test('an error rule set back to warn is a raise, a truly new rule is not', () => {
  const base = { 'a.ts': { 'max-lines': 1 } };
  const baseRules = ['max-lines'];
  assert.ok(ERROR_RULES.every((rule) => READABILITY_RULES.includes(rule)));
  assert.equal(raises(base, { 'a.ts': { 'max-lines': 1, 'max-depth': 1 } }, baseRules).length, 1);
  assert.equal(raises(base, { 'b.ts': { complexity: 2 } }, baseRules).length, 1);
  assert.deepEqual(raises(base, { 'b.ts': { 'guards/long-comment': 2 } }, baseRules), []);
  assert.equal(raises(base, { 'a.ts': { 'max-lines': 2 } }, baseRules).length, 1);
});

test('a rule the base does not list is new, so its first counts are not a raise', () => {
  const base = { 'a.ts': { 'max-lines': 1 } };
  const next = {
    'a.ts': { 'max-lines': 1, 'guards/long-comment': 2 },
    'b.ts': { 'guards/long-comment': 1 },
  };
  assert.equal(raises(base, next).length, 2);
  assert.deepEqual(raises(base, next, ['max-lines']), []);
  assert.equal(raises(base, { 'a.ts': { 'max-lines': 2 } }, ['max-lines']).length, 1);
});

test('a new long comment fails in a listed file past its count and in an unlisted file', () => {
  const rule = 'guards/long-comment';
  assert.ok(RATCHET_RULES.includes(rule));
  const results = [
    { filePath: '/r/listed.ts', messages: [msg(rule), msg(rule), msg(rule)] },
    { filePath: '/r/new.ts', messages: [msg(rule)] },
    { filePath: '/r/ok.ts', messages: [msg(rule)] },
  ];
  const counts = countByFile(results, '/r', new Set(['listed.ts', 'new.ts', 'ok.ts']));
  const allowed = { 'listed.ts': { [rule]: 2 }, 'ok.ts': { [rule]: 1 } };
  assert.deepEqual(
    overCounts(counts, allowed).map((row) => [row.file, row.count, row.limit]),
    [
      ['listed.ts', 3, 2],
      ['new.ts', 1, 0],
    ],
  );
});

test('a new eslint-disable of the long-comment rule fails', () => {
  const dis = 'eslint-' + 'disable';
  const diff = ['+++ b/packages/x/src/a.ts', `+// ${dis}-next-line guards/long-comment`].join('\n');
  assert.ok(READABILITY_RULES.includes('guards/long-comment'));
  assert.equal(bannedDisables(diff).length, 1);
});

test('a new eslint-disable of a ratcheted rule fails, one for another rule or in prose does not', () => {
  const dis = 'eslint-' + 'disable';
  const diff = [
    '+++ b/packages/x/src/a.ts',
    `+  // ${dis}-next-line complexity`,
    `+  // ${dis}-next-line no-control-regex -- complexity is not the rule here`,
    `+  /* ${dis} max-params, id-length */`,
    `+  // ${dis}-next-line`,
    '+++ b/docs/x.md',
    `+  ${dis} complexity`,
  ].join('\n');
  assert.deepEqual(
    bannedDisables(diff).map((hit) => hit.split(': ')[1]),
    [`// ${dis}-next-line complexity`, `/* ${dis} max-params, id-length */`, `// ${dis}-next-line`],
  );
});

test('a new eslint-disable of a readability rule that is an error fails too, so the ratchet list is not the ban list', () => {
  const dis = 'eslint-' + 'disable';
  const diff = ['+++ b/packages/x/src/a.ts', `+  // ${dis}-next-line max-depth`].join('\n');
  assert.ok(!RATCHET_RULES.includes('max-depth'));
  assert.ok(RATCHET_RULES.every((rule) => READABILITY_RULES.includes(rule)));
  assert.equal(bannedDisables(diff).length, 1);
});

test('the allow file is sorted, positive, lists its rules, and names tracked files only', () => {
  const allow = JSON.parse(
    readFileSync(path.join(ROOT, 'configs/lint-ratchet.allow.json'), 'utf8'),
  );
  assert.deepEqual(allow.rules, RATCHET_RULES);
  assert.deepEqual(Object.keys(allow.files), Object.keys(sortCounts(allow.files)));
  const tracked = new Set(
    execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n'),
  );
  for (const [file, rules] of Object.entries<Record<string, number>>(allow.files)) {
    assert.ok(tracked.has(file), `${file} is not a tracked file: run yarn lint:ratchet --update`);
    for (const [rule, count] of Object.entries(rules)) {
      assert.ok(
        RATCHET_RULES.includes(rule) && Number.isInteger(count) && count > 0,
        `${file} ${rule}: ${count}`,
      );
    }
  }
});

test('the gate script uses its own eslint cache folder, not the --quiet-era one', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts['lint:gate'].includes('eslint-ratchet'));
  assert.ok(!pkg.scripts['lint:gate'].includes('eslint-gate'));
});

test('with files given the stale scope is only those files, else every touched path', () => {
  const touched = new Set(['a.ts', 'b.ts']);
  assert.deepEqual([...staleScope(new Set(['a.ts']), touched)], ['a.ts']);
  assert.deepEqual([...staleScope(null, touched)], ['a.ts', 'b.ts']);
});

test('deleted files are split off before eslint runs', () => {
  const { present, missing } = splitExisting(['a.ts', 'gone.ts'], (file) => file === 'a.ts');
  assert.deepEqual(present, ['a.ts']);
  assert.deepEqual(missing, ['gone.ts']);
});

test('an inline eslint rule-config comment for a ratcheted rule is banned like a disable', () => {
  const cfg = 'es' + 'lint';
  const diff = [
    '+++ b/packages/x/src/a.ts',
    `+/* ${cfg} complexity: "off" */`,
    `+/* ${cfg} max-params: ["warn", 9] */`,
    `+/* ${cfg} no-console: "off" */`,
  ].join('\n');
  const hits = bannedDisables(diff);
  assert.equal(hits.length, 2);
  assert.ok(hits[0].includes('complexity') && hits[1].includes('max-params'));
});

test('a base without an allow file passes only before main has one, and no base is reported', () => {
  assert.equal(missingBaseProblem('abc', false, false), null);
  assert.equal(missingBaseProblem('abc', true, true), null);
  assert.ok(missingBaseProblem('abc', false, true));
  assert.ok(missingBaseProblem(null, false, false));
});

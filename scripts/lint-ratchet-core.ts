// The pure rules of the lint ratchet (scripts/lint-ratchet.mjs runs git and eslint and calls these; configs/lint-ratchet.allow.json
// is the data). A "counts" object is { "<repo-relative file>": { "<rule id>": <number of eslint messages> } }; absent means zero.

export type Counts = Record<string, Record<string, number>>;
export type Row = { file: string; rule: string; count: number; limit: number };
type LintResult = {
  filePath: string;
  messages: {
    ruleId: string | null;
    severity: number;
    line: number;
    column: number;
    message: string;
  }[];
};

/** The rules the ratchet counts (`warn` in eslint.config.mjs; the allow file lists the same ids under "rules"). */
export const RATCHET_RULES = ['guards/long-comment', 'max-lines', 'max-params'];

/** The readability rules that are errors in eslint.config.mjs (no counts): setting one back to warn is a raise even though the base's allow file does not list it. */
export const ERROR_RULES = [
  'complexity',
  'guards/long-guard',
  'max-depth',
  'max-lines-per-function',
  'no-negated-condition',
  'sonarjs/cognitive-complexity',
];

/** Every readability rule, the ratcheted ones and the ones that are errors: a new eslint-disable of any of them fails. */
export const READABILITY_RULES = [...RATCHET_RULES, ...ERROR_RULES];

const relativePath = (result: LintResult, root: string) =>
  result.filePath.startsWith(`${root}/`) ? result.filePath.slice(root.length + 1) : result.filePath;

const isWarn = (message: { severity: number }) => message.severity !== 2;

/** Counts of the readability rules at warn per file (errors are errorLines'), from eslint's JSON results, for the files in `tracked` (a Set of repo-relative paths). */
export function countByFile(
  results: LintResult[],
  root: string,
  tracked: Set<string>,
  rules: string[] = READABILITY_RULES,
): Counts {
  const counts: Counts = {};
  for (const result of results) {
    const file = relativePath(result, root);
    if (!tracked.has(file)) {
      continue;
    }
    for (const message of result.messages.filter(isWarn)) {
      if (message.ruleId && rules.includes(message.ruleId)) {
        counts[file] ??= {};
        counts[file][message.ruleId] = (counts[file][message.ruleId] ?? 0) + 1;
      }
    }
  }
  return counts;
}

/** The files with an eslint error (severity 2) in the results, as `file:line:col rule message` lines. */
export function errorLines(results: LintResult[], root: string, tracked: Set<string>): string[] {
  return results.flatMap((result) => {
    const file = relativePath(result, root);
    return tracked.has(file)
      ? result.messages
          .filter((message) => message.severity === 2)
          .map(
            (message) =>
              `${file}:${message.line}:${message.column} ${message.ruleId ?? ''} ${message.message}`,
          )
      : [];
  });
}

const allCounts = (counts: Counts, file: string) => Object.entries(counts[file] ?? {});

/** Every file/rule whose actual count is above the allowed one (a file or rule not in `allowed` allows zero). `scope` null = all files. */
export function overCounts(
  actual: Counts,
  allowed: Counts,
  scope: Set<string> | null = null,
): Row[] {
  const out: Row[] = [];
  for (const file of Object.keys(actual)) {
    if (scope && !scope.has(file)) {
      continue;
    }
    for (const [rule, count] of allCounts(actual, file)) {
      const limit = allowed[file]?.[rule] ?? 0;
      if (count > limit) {
        out.push({ file, rule, count, limit });
      }
    }
  }
  return out;
}

/** Allowed entries in `scope` above the actual count (a clean or deleted file counts zero): the budget is lowered with --update. */
export function staleEntries(actual: Counts, allowed: Counts, scope: Set<string>): Row[] {
  const out: Row[] = [];
  for (const file of scope) {
    for (const [rule, limit] of allCounts(allowed, file)) {
      const count = actual[file]?.[rule] ?? 0;
      if (count < limit) {
        out.push({ file, rule, count, limit });
      }
    }
  }
  return out;
}

/** `allowed` with each renamed file's entry moved to its new path (`renames` is a Map old -> new). */
export function carryRenames(allowed: Counts, renames: Map<string, string>): Counts {
  const out = { ...allowed };
  for (const [from, target] of renames) {
    if (out[from]) {
      out[target] = { ...out[from], ...out[target] };
      delete out[from];
    }
  }
  return out;
}

/**
 * The allow counts after --update: each in-scope entry lowered to its actual count (zero entries dropped), the rest kept. A
 * count above its entry (or a file with none) is not taken: it comes back in `refused`.
 */
export function lowered(
  actual: Counts,
  allowed: Counts,
  scope: Set<string> | null,
): { next: Counts; refused: Row[] } {
  const next: Counts = {};
  const refused = overCounts(actual, allowed, scope);
  for (const file of new Set([...Object.keys(allowed), ...Object.keys(actual)])) {
    const keep = scope === null || scope.has(file);
    for (const [rule, limit] of allCounts(allowed, file)) {
      const count = keep ? Math.min(limit, actual[file]?.[rule] ?? 0) : limit;
      if (count > 0) {
        next[file] = { ...next[file], [rule]: count };
      }
    }
  }
  return { next, refused };
}

/**
 * Every file/rule in `next` above its entry in `base`, or listed where `base` has none: a raise of the budget. A rule the base's
 * allow file does not list (`baseRules`) and that is not an error rule is new: the card that adds it sets its first counts.
 */
export function raises(base: Counts, next: Counts, baseRules?: string[]): Row[] {
  return overCounts(next, base)
    .filter((row) => !baseRules || baseRules.includes(row.rule) || ERROR_RULES.includes(row.rule))
    .map(({ file, rule, count, limit }) => ({ file, rule, count, limit }));
}

/** The allow file's counts with sorted keys, so a diff touches one line per change. */
export function sortCounts(counts: Counts): Counts {
  const out: Counts = {};
  for (const file of Object.keys(counts).sort()) {
    out[file] = Object.fromEntries(
      Object.entries(counts[file]).sort(([one], [two]) => (one < two ? -1 : 1)),
    );
  }
  return out;
}

/** `git diff -M --name-status` text as { renames: Map old -> new, touched: Set of every old and new path }. */
export function parseNameStatus(text: string): {
  renames: Map<string, string>;
  touched: Set<string>;
} {
  const renames = new Map<string, string>();
  const touched = new Set<string>();
  for (const line of text.split('\n').filter(Boolean)) {
    const [status, first, second] = line.split('\t');
    touched.add(first);
    if (status.startsWith('R') && second) {
      renames.set(first, second);
      touched.add(second);
    }
  }
  return { renames, touched };
}

const CODE_FILE = /\.(?:ts|tsx|js|mjs)$/;
const unquote = (name: string) => name.trim().replace(/^(["'])(.*)\1$/, '$2');
const INLINE_CONFIG = /\/\*\s*eslint\s+([^*]*)/;
const DISABLE = /eslint-disable(?:-next-line|-line)?\b([^\n]*)/;

/** Whether a source line has an eslint-disable comment that names a readability rule (or no rule at all, which disables every one). */
function disablesReadability(line: string, rules: string[]): boolean {
  const entries = INLINE_CONFIG.exec(line)?.[1].split(',') ?? [];
  if (entries.some((entry) => rules.includes(unquote(entry.split(':')[0])))) {
    return true;
  }
  const found = DISABLE.exec(line);
  if (!found) {
    return false;
  }
  const listed = found[1].split(/\s--\s/)[0].replace(/\*\/.*$/, '');
  const names = listed.split(/[\s,]+/).filter(Boolean);
  return names.length === 0 || names.some((name) => rules.includes(name));
}

/**
 * Lines a diff adds that disable a readability rule (or every rule) with an eslint-disable comment: a new bypass of the rules.
 * `diff` is `git diff -U0` text; a ` -- reason` after the rule list is not read.
 */
export function bannedDisables(diff: string, rules: string[] = READABILITY_RULES): string[] {
  const out: string[] = [];
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '');
    } else if (line.startsWith('+') && CODE_FILE.test(file) && disablesReadability(line, rules)) {
      out.push(`${file}: ${line.slice(1).trim()}`);
    }
  }
  return out;
}

/** The files that exist, and the given ones that do not (deleted: eslint would throw on them, the stale check still wants them). */
export function splitExisting(
  files: string[],
  exists: (file: string) => boolean,
): { present: string[]; missing: string[] } {
  return { present: files.filter(exists), missing: files.filter((file) => !exists(file)) };
}

/** The paths whose allowance can be stale: only the given files when a subset was linted, else every touched path. */
export function staleScope(scope: Set<string> | null, touched: Set<string>): Set<string> {
  return scope ?? touched;
}

/** Why a base without an allow file is not the card that adds it: main already has one, or no base was found at all. */
export function missingBaseProblem(
  base: string | null,
  baseHasAllow: boolean,
  mainHasAllow: boolean,
): string | null {
  if (!base) {
    return 'no base found (set RATCHET_BASE or make main resolvable): the raise guard, stale and disable checks cannot run';
  }
  return !baseHasAllow && mainHasAllow
    ? `the base ${base} has no allow file but main does: only the commit that lands it may add it`
    : null;
}

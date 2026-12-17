#!/usr/bin/env node
// The lint ratchet (card bl_mxhqapj30a94d3): max-lines, max-params and guards/long-comment are warnings in eslint.config.mjs, and this holds them. One
// eslint pass (JSON, warnings kept) over the tracked files; it fails on any eslint error, on a file with more warnings of a
// ratcheted rule than configs/lint-ratchet.allow.json allows (a file not listed allows zero), on an allowance raised against the
// base, on a stale allowance for a file this branch touched, and on a new eslint-disable of a readability rule. Usage:
//   node scripts/lint-ratchet.mjs [--cache-location DIR] [--update | --init] [files...]
// No files = the whole repo. The base for renames, the raise guard and the touched files is $RATCHET_BASE or the merge-base with main.
// --update lowers the allowance to today's counts (never raises: a count above its entry is refused); --init writes the file once.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  RATCHET_RULES,
  bannedDisables,
  carryRenames,
  countByFile,
  errorLines,
  lowered,
  overCounts,
  missingBaseProblem,
  parseNameStatus,
  raises,
  sortCounts,
  splitExisting,
  staleEntries,
  staleScope,
} from './lint-ratchet-core.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const ALLOW = 'configs/lint-ratchet.allow.json';

const git = (args) =>
  execFileSync('git', ['-C', ROOT, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
const readAllow = (text) => JSON.parse(text).files;
const readRules = (text) => JSON.parse(text).rules;
const fail = (rows) => {
  process.stderr.write(`lint-ratchet: ${rows.join('\n')}\n`);
  process.exit(1);
};

function parseArgs(argv) {
  const opts = { files: [], update: false, init: false, cacheLocation: null };
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--update') {
      opts.update = true;
    } else if (argv[index] === '--init') {
      opts.init = true;
    } else if (argv[index] === '--cache-location') {
      opts.cacheLocation = argv[++index];
    } else {
      opts.files.push(argv[index]);
    }
  }
  return opts;
}

function baseSha() {
  if (process.env.RATCHET_BASE) {
    return process.env.RATCHET_BASE;
  }
  try {
    return git(['merge-base', 'HEAD', 'main']).trim();
  } catch {
    return null;
  }
}

function runEslint(files, cacheLocation) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-ratchet-'));
  const out = path.join(dir, 'lint.json');
  const args = ['eslint', '--cache', '--cache-strategy', 'content', '-f', 'json', '-o', out];
  if (cacheLocation) {
    args.push('--cache-location', cacheLocation);
  }
  const { present } = splitExisting(files, (file) => existsSync(path.resolve(ROOT, file)));
  if (files.length > 0 && present.length === 0) {
    return [];
  }
  const targets = files.length > 0 ? present : ['.'];
  const run = spawnSync('yarn', [...args, ...targets], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  try {
    if (!existsSync(out)) {
      fail([`eslint did not finish (exit ${run.status})`]);
    }
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const over = (rows) =>
  rows.map(({ file, rule, count, limit }) => `${file} ${rule}: ${count} > allowed ${limit}`);
const under = (rows) =>
  rows.map(({ file, rule, count, limit }) => `${file} ${rule}: ${count} < allowed ${limit}`);

function writeAllow(files) {
  const target = path.join(ROOT, ALLOW);
  writeFileSync(
    `${target}.tmp`,
    `${JSON.stringify({ rules: RATCHET_RULES, files: sortCounts(files) }, null, 2)}\n`,
  );
  renameSync(`${target}.tmp`, target);
}

/** The base's allowance with its renames carried, and the renames, touched files and diff against the base (empty with no base). */
function againstBase(base) {
  if (!base) {
    return { baseAllowed: null, baseRules: [], renames: new Map(), touched: new Set(), diff: '' };
  }
  const { renames, touched } = parseNameStatus(git(['diff', '-M', '--name-status', base]));
  let baseAllowed = null;
  let baseRules = [];
  try {
    const text = git(['show', `${base}:${ALLOW}`]);
    baseAllowed = carryRenames(readAllow(text), renames);
    baseRules = readRules(text);
  } catch {
    // the base has no allow file: the card that adds it
  }
  return { baseAllowed, baseRules, renames, touched, diff: git(['diff', '-M', '-U0', base]) };
}

function mainHasAllow() {
  try {
    git(['show', `main:${ALLOW}`]);
    return true;
  } catch {
    return false;
  }
}

/** The problem with the base (null when fine); with no base at all it is printed, not failed. */
function checkBase(opts, base, baseHasAllow) {
  const problem =
    opts.update || opts.init ? null : missingBaseProblem(base, baseHasAllow, mainHasAllow());
  if (problem && !base) {
    process.stderr.write(`lint-ratchet: ${problem}\n`);
    return null;
  }
  return problem;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tracked = new Set(git(['ls-files']).split('\n').filter(Boolean));
  const base = baseSha();
  const { baseAllowed, baseRules, renames, touched, diff } = againstBase(base);
  const baseProblem = checkBase(opts, base, baseAllowed !== null);
  const results = runEslint(opts.files, opts.cacheLocation);
  const actual = countByFile(results, ROOT, tracked);
  const scope =
    opts.files.length > 0
      ? new Set(opts.files.map((file) => path.relative(ROOT, path.resolve(file))))
      : null;
  if (opts.init) {
    return writeAllow(countByFile(results, ROOT, tracked, RATCHET_RULES));
  }
  const written = readAllow(readFileSync(path.join(ROOT, ALLOW), 'utf8'));
  const allowed = carryRenames(written, renames);
  if (opts.update) {
    const { next, refused } = lowered(actual, allowed, scope);
    writeAllow(next);
    return refused.length > 0
      ? fail(['refused to raise (an allowance only shrinks):', ...over(refused)])
      : undefined;
  }
  const problems = [
    ...errorLines(results, ROOT, tracked)
      .slice(0, 50)
      .map((line) => `error ${line}`),
    ...over(overCounts(actual, written, scope)),
    ...(baseProblem ? [baseProblem] : []),
    ...(baseAllowed ? over(raises(baseAllowed, written, baseRules)) : []),
    ...bannedDisables(diff).map((hit) => `new eslint-disable of a readability rule: ${hit}`),
  ];
  const stale = staleEntries(actual, written, staleScope(scope, touched));
  if (problems.length + stale.length > 0) {
    fail([
      ...problems,
      ...(stale.length > 0
        ? ['stale allowance (run `yarn lint:ratchet --update`, commit it):', ...under(stale)]
        : []),
    ]);
  }
}

main();

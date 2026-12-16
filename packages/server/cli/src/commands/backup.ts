/*
 * `once-upon backup` and `once-upon restore`: a dated copy of the home outside it, and the copy put back. The work is core's
 * (features/backup); these read and write files only and never call the bridge.
 */
import path from 'node:path';
import readline from 'node:readline/promises';
import { backupDirOf, isDue, runBackup } from '@once-upon-a-diff/core/features/backup/backup';
import { planRestore, runRestore } from '@once-upon-a-diff/core/features/backup/restore';
import type { PathMap } from '@once-upon-a-diff/core/features/backup/rewrite-paths';
import { out } from '../output.ts';

import type { CliOpts, Command } from '../types.ts';

const megabytes = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

function backupTarget(home: string, opts: CliOpts): string | null {
  const ifDue = opts['if-due'] === true;
  const dir = backupDirOf(home, typeof opts.to === 'string' ? opts.to : undefined);
  if (!dir && ifDue) {
    return null;
  }
  if (!dir) {
    throw new Error(
      'no backup folder: edit config.json and set backup_dir to a folder outside the home, or pass --to DIR',
    );
  }
  return ifDue && !isDue(dir, new Date()) ? null : dir;
}

function keepOf(opts: CliOpts): number | undefined {
  const keep = typeof opts.keep === 'string' ? Number(opts.keep) : undefined;
  if (keep !== undefined && !(keep >= 1)) {
    throw new Error('--keep takes a number of copies, 1 or more');
  }
  return keep;
}

function runBackupVerb(home: string, _cfg: unknown, opts: CliOpts) {
  const dir = backupTarget(home, opts);
  if (!dir) {
    return;
  }
  const keep = keepOf(opts);
  const done = runBackup(home, dir, keep === undefined ? {} : { keep });
  out(`backed up ${done.files} files (${megabytes(done.bytes)}) to ${done.copy}`);
  if (done.pruned.length) {
    out(`removed older copies: ${done.pruned.join(', ')}`);
  }
}

/** `--map OLD=NEW`: one more path prefix to rewrite. */
function mapOf(opts: CliOpts): PathMap[] {
  if (opts.map === undefined) {
    return [];
  }
  const [from, target] = typeof opts.map === 'string' ? opts.map.split('=') : [];
  if (!from || !target) {
    throw new Error('--map takes OLD=NEW (two folders)');
  }
  return [{ from, to: target }];
}

async function wantsRewrite(opts: CliOpts, total: number): Promise<boolean> {
  if (opts['rewrite-paths'] === true) {
    return true;
  }
  if (opts['no-rewrite-paths'] === true || !total) {
    return false;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    out(
      'paths not rewritten: run again with --rewrite-paths to rewrite them (or --no-rewrite-paths to silence this)',
    );
    return false;
  }
  const asker = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await asker.question('Rewrite these paths for this machine? [y/N] ');
  asker.close();
  return /^y/i.test(answer.trim());
}

async function runRestoreVerb(home: string, _cfg: unknown, opts: CliOpts) {
  const [copy] = opts._ ?? [];
  if (!copy) {
    throw new Error(
      'usage: once-upon restore COPY [--force] [--dry-run] [--rewrite-paths] [--map OLD=NEW]',
    );
  }
  const map = mapOf(opts);
  const folder = path.resolve(copy);
  const plan = planRestore(folder, home, map);
  const total = Object.values(plan.counts).reduce((sum, count) => sum + count, 0);
  out(
    `copy of ${plan.manifest.createdAt} from ${plan.manifest.home} (${plan.manifest.files.length} files)`,
  );
  for (const [file, count] of Object.entries(plan.counts)) {
    out(`  ${count} path values in ${file} under ${plan.maps.map((map) => map.from).join(' or ')}`);
  }
  if (opts['dry-run'] === true) {
    out(
      plan.homeInUse
        ? `${home} is in use: a real restore needs --force`
        : 'dry run: nothing written',
    );
    return;
  }
  const rewrite = await wantsRewrite(opts, total);
  const done = runRestore(folder, home, { force: opts.force === true, rewrite, map });
  out(`restored ${done.files} files into ${home}`);
  if (done.movedAside) {
    out(`the old home is at ${done.movedAside} (its token was kept)`);
  }
  if (!rewrite && path.resolve(plan.manifest.home) !== path.resolve(home)) {
    out(
      'the stories are not served until `once-upon doctor --fix`: stories.json still names the old home',
    );
  }
  out('the token is not part of a backup: `once-upon setup` makes one when the home has none.');
  out('config.json came back as it was: check backup_dir and checkout_dirs for this machine.');
  out(
    'stories kept inside a repo (<repo>/.once-upon) were never in the backup: they are in the repos.',
  );
}

export const backupCommands: Command[] = [
  {
    name: 'backup',
    usage: [
      '  once-upon backup  [--to DIR] [--keep N] [--if-due]            copy what the home holds that nothing can rebuild (never the token) to <backup_dir>/once-upon-backup-<date>/,',
      '                    keeping the newest 2 copies; backup_dir is set in config.json; --if-due does nothing when the newest copy is under 20 hours old',
    ],
    run: runBackupVerb,
  },
  {
    name: 'restore',
    usage: [
      '  once-upon restore COPY [--force] [--dry-run] [--rewrite-paths|--no-rewrite-paths] [--map OLD=NEW]',
      '                    put a backup back as the home: refuses a damaged copy, a running bridge, and a home with files in it unless --force (the old home moves aside, its token stays);',
      '                    paths of the old machine are rewritten with --rewrite-paths (asked on a terminal, listed only otherwise); --map adds a folder prefix outside the old home folder',
    ],
    run: runRestoreVerb,
  },
];

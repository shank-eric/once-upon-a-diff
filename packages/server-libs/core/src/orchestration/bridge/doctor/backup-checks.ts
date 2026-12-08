import { backupDirOf, newestBackupAt } from '../../../features/backup/backup.ts';
import { pathExists } from '@once-upon-a-diff/adapters/stores/fs/files';
import { type Check, type Finding, localTime } from './finding.ts';

/** A backup older than this many days is stale. */
export const BACKUP_STALE_DAYS = 3;
import { DAY_MS } from '@once-upon-a-diff/terms/retention';

/** The backup line from the facts alone: the folder (null when not set), whether it is there, and when the newest copy was made. */
export function backupFinding(
  dir: string | null,
  dirExists: boolean,
  newestIso: string | null,
  now: Date,
): Finding {
  const name = 'Backup';
  if (!dir) {
    return {
      level: 'INFO',
      name,
      detail: 'no backup configured (backup_dir in config.json)',
    };
  }
  const fix = 'Run: once-upon backup';
  if (!dirExists) {
    return { level: 'WARN', name, detail: `the backup folder ${dir} is not there`, fix };
  }
  if (!newestIso) {
    return { level: 'WARN', name, detail: `no backup in ${dir}`, fix };
  }
  const age = now.getTime() - Date.parse(newestIso);
  if (age > BACKUP_STALE_DAYS * DAY_MS) {
    return {
      level: 'WARN',
      name,
      detail: `the newest backup is ${Math.floor(age / DAY_MS)} days old (${localTime(newestIso)})`,
      fix,
    };
  }
  return { level: 'PASS', name, detail: `newest backup ${localTime(newestIso)}` };
}

export const backupCheck: Check = ({ home }) => {
  const dir = backupDirOf(home);
  return [
    backupFinding(dir, !!dir && pathExists(dir), dir ? newestBackupAt(dir) : null, new Date()),
  ];
};

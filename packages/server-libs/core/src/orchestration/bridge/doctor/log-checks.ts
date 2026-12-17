import { bigLogs, compactLogs, liveSessionIds } from '../compact-logs.ts';
import { sweepHome } from '../home-retention.ts';
import { type Check } from './finding.ts';

/** The logs only grow: a plain doctor says when one is big, `--fix` rewrites them smaller and keeps the old ones. */
export const logsCheck: Check = async ({ home, fix, keepDays }) => {
  if (fix) {
    // a session still running keeps its card; with a registry that cannot be trusted, every session card stays
    const done = compactLogs(home, {
      archiveDays: keepDays,
      liveSessions: await liveSessionIds(home),
    });
    const swept = await sweepHome(home);
    const nothing = `nothing in agents.jsonl, backlog.jsonl or inbox.jsonl to drop (runs older than ${keepDays} days)`;
    const all = [...done, ...swept];
    return [{ level: 'PASS', name: 'Logs', detail: all.length ? all.join('; ') : nothing }];
  }
  const big = bigLogs(home);
  if (!big.length) {
    return [];
  }
  return [
    {
      level: 'WARN',
      name: 'Logs',
      detail: big.join(', '),
      fix: 'Run: once-upon compact (what goes is archived under archive/, the latest old log is kept beside the new one)',
    },
  ];
};

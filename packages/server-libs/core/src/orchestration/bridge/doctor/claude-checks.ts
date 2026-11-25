import path from 'node:path';
import { Listening } from '../../../features/listeners/service.ts';
import {
  claudeConfigDir,
  LISTEN_HOOK,
  listenHookWired,
} from '../../../features/sessions/hook-setup.ts';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import {
  liveSessions,
  registryHealth,
  registryNote,
  registryProblem,
} from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { hookFileCount } from '@once-upon-a-diff/adapters/claude-sessions/hook-status';
import { freshStatusLineIds } from '@once-upon-a-diff/adapters/claude-sessions/statusline';
import { type Check, countOf, localTime } from './finding.ts';

/** A Claude session listening for questions. */
export const listeningCheck: Check = ({ home }) => {
  const all = new Listening(home).all();
  const live = all.filter((listener) => listener.live);
  if (live.length) {
    const sayLive = (listener: (typeof live)[number]) =>
      `${listener.consumer} (${listener.story || listener.repo || 'everything'}, ${listener.state}, ${listener.age_s}s ago)`;
    return [{ level: 'PASS', name: 'Claude listening', detail: live.map(sayLive).join(', ') }];
  }
  return [
    {
      level: 'WARN',
      name: 'Claude listening',
      detail: all.length
        ? `no live listener; last was ${all[0].consumer} ${localTime(all[0].at)}`
        : 'no Claude session has ever listened',
      fix: 'In Claude Code, in the repo you want to listen for: /once-upon-listen <owner/name>. Until then, questions wait in the inbox.',
    },
  ];
};

/** Claude Code's session files, which the board reads with no promise that their format holds. */
export const sessionsCheck: Check = async ({ home }) => {
  const sessionsDir = readSettings(home).board.sessionsDir;
  const registry = await registryHealth(sessionsDir);
  const note = registryNote(registry);
  const trouble = registryProblem(registry);
  return [
    {
      level: trouble ? 'WARN' : 'PASS',
      name: 'Claude sessions',
      detail:
        trouble ??
        `${countOf(registry.seen, 'session file')} read in ${sessionsDir}${note ? ` (${note})` : ''}`,
      fix: trouble
        ? `Look in ${sessionsDir}: a Claude Code update may have renamed a field or moved the folder, or the files' permissions changed (set board_sessions_dir in config.json if it moved)`
        : null,
    },
  ];
};

/** The status hook, which says Waiting and Done in any terminal: its files appear once it is wired into Claude Code. */
export const statusHookCheck: Check = ({ home }) => {
  const files = hookFileCount(home);
  const folder = path.join(home, 'status');
  return [
    {
      level: files ? 'PASS' : 'WARN',
      name: 'Status hook',
      detail: files
        ? `${countOf(files, 'status file')} in ${folder}`
        : `no status file in ${folder}: the board shows no Waiting or Done, only Claude Code's busy or idle`,
      fix: files
        ? null
        : 'Wire extras/hooks/board-status.sh into Claude Code hooks (README, "Board status hook"); the file appears on the next prompt',
    },
  ];
};

/** The listen hook, which starts a queued Start listening in any terminal: wired in Claude Code's settings or not. */
export const listenHookCheck: Check = () => {
  const wired = listenHookWired();
  const settingsFile = path.join(claudeConfigDir(), 'settings.json');
  const says = {
    true: `${LISTEN_HOOK} is in ${settingsFile}`,
    unreadable: `${settingsFile} could not be read, so the hook is unknown`,
  } as Record<string, string>;
  return [
    {
      level: wired === true ? 'PASS' : 'WARN',
      name: 'Listen hook',
      detail:
        says[String(wired)] ??
        `${LISTEN_HOOK} is not in ${settingsFile}: with no iTerm tab, Start listening can only show the line to run by hand`,
      fix:
        wired === true
          ? null
          : 'Run once-upon install-hooks: it prints the "hooks" block to add (nothing is written for you)',
    },
  ];
};

/**
 * The board's context and usage come from status line files: live sessions and none of them writing one is the setup left
 * undone (a session that is not interactive has no status line to render).
 */
export const statusLineCheck: Check = async ({ home }) => {
  const live = (await liveSessions(readSettings(home).board.sessionsDir)).filter(
    (session) => !session.kind || session.kind === 'interactive',
  );
  if (!live.length) {
    return [];
  }
  const fresh = freshStatusLineIds(home, Date.now());
  const writing = live.filter((session) => fresh.has(session.session)).length;
  return [
    {
      level: writing ? 'PASS' : 'WARN',
      name: 'Status line',
      detail: writing
        ? `${writing} of ${countOf(live.length, 'live session')} wrote its context and usage for the board lately`
        : `${countOf(live.length, 'live Claude session')}, and none has written ${path.join(home, 'statusline')}/<session id>.json in the last 6 hours: the board shows no context or usage`,
      fix: writing
        ? null
        : 'Run once-upon setup: it prints the line to add to your Claude Code status line (extras/statusline-snippet.sh); the next render of any session then writes it',
    },
  ];
};

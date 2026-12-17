/** Import this first, so no test reads the real ~/Development, ~/.claude or ~/.once-upon. */
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './tmp-root.ts';
import { assertNoLiveTimers } from './timers.ts';

assertNoLiveTimers();

process.env.ONCE_UPON_DEV_DIR = mkdtempSync(path.join(os.tmpdir(), 'once-upon-dev-'));
export const CLAUDE_DIR = mkdtempSync(path.join(os.tmpdir(), 'once-upon-claude-'));
process.env.CLAUDE_CONFIG_DIR = CLAUDE_DIR;
// the bridge's home holds config.json, whose board_larmor_dir names the real Larmor checkout (voice_ctl, and through it
// ~/.larmor): a test that does not make its own home gets this empty one, never Eric's ~/.once-upon
const HOME_DIR = mkdtempSync(path.join(os.tmpdir(), 'once-upon-home-'));
process.env.ONCE_UPON_HOME = HOME_DIR;
process.env.ONCE_UPON_NO_HOST_CHECK = '1';
delete process.env.CLAUDE_CODE_SESSION_ID;
// the heavy lock the board reads for who holds it: never the real ~/.cache one, where a live agent's name would be a holder here
process.env.ONCE_UPON_HEAVY_LOCK = path.join(
  mkdtempSync(path.join(os.tmpdir(), 'once-upon-heavy-')),
  'heavy-run.lock',
);

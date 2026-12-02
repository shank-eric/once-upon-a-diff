/*
 * The Claude Code processes on this Mac, read from the process table. A terminal keeps one `claude` process for its whole life
 * while its session id changes on every `/clear`, so a run is tied to the process that owned it (its pid, recorded at start), not
 * to an id. Only the `claude` program itself counts: the programs it starts (a shell, an MCP server, a bridge) outlive it or carry
 * a stale id, and prove nothing about it.
 */
import { run } from '../os.ts';

interface Row {
  ppid: number;
  claude: boolean;
}

/** `claude` or a path ending in it as the program (`comm`, the whole path, spaces allowed), not an argument that mentions it. */
const CLAUDE_PROGRAM = /(?:^|\/)claude$/;

/** What Claude Code runs as a helper of the browser (`claude --chrome-native-host`): it is not a session. */
const NOT_A_SESSION = /\s--chrome-native-host(?:\s|$)/;

/** Whether a process is a Claude Code session's own: the program is `claude` and it was not started as a browser's native host. */
const isClaudeSession = (program: string, command: string): boolean =>
  CLAUDE_PROGRAM.test(program) && !NOT_A_SESSION.test(command);

/** The rows of a `ps -o pid=,ppid=,<column>=` listing as pid to [ppid, column], or null when `ps` could not answer (it failed or ran past the limit). */
async function listing(column: string): Promise<Map<number, [number, string]> | null> {
  const text = await run('ps', ['-ax', '-o', `pid=,ppid=,${column}=`], 6000);
  if (text === null) {
    return null;
  }
  const rows = new Map<number, [number, string]>();
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) {
      rows.set(Number(match[1]), [Number(match[2]), match[3]]);
    }
  }
  return rows;
}

/** Every process's parent and whether it is a Claude session's process, or null when `ps` could not answer. */
async function processTable(): Promise<Map<number, Row> | null> {
  const [programs, commands] = await Promise.all([listing('comm'), listing('command')]);
  if (!programs || !commands) {
    return null;
  }
  return new Map(
    [...programs].map(([pid, [ppid, program]]) => [
      pid,
      { ppid, claude: isClaudeSession(program, commands.get(pid)?.[1] ?? '') },
    ]),
  );
}

/** The pids of the running Claude processes, or null when `ps` could not answer: no answer, not an empty set. */
export async function liveClaudePids(): Promise<Set<number> | null> {
  const table = await processTable();
  if (!table) {
    return null;
  }
  return new Set([...table].filter(([, row]) => row.claude).map(([pid]) => pid));
}

/** The pid of the Claude process this process runs under (the nearest `claude` ancestor), or null when there is none or `ps` could not say. */
export async function owningClaudePid(from: number = process.pid): Promise<number | null> {
  const table = await processTable();
  const seen = new Set<number>();
  for (let pid = from; table && pid > 1 && !seen.has(pid); pid = table.get(pid)?.ppid ?? 0) {
    seen.add(pid);
    if (table.get(pid)?.claude) {
      return pid;
    }
  }
  return null;
}

import { open } from 'node:fs/promises';
import { forgetExcept, locateTranscript } from './transcripts.ts';

const CHUNK = 64 * 1024;
/** A transcript this long with no prompt in it is not blank. */
const GIVE_UP = 4 * 1024 * 1024;

const WRAPPERS =
  /<(local-command-caveat|local-command-stdout|local-command-stderr|command-name|command-message|command-args|system-reminder|ide_[a-z_]+)>[\s\S]*?(?:<\/\1>|$)/g;

/** Whether text has anything in it once the command and caveat wrappers are taken out. */
const hasPrompt = (text: string): boolean => text.replace(WRAPPERS, '').trim() !== '';

interface Line {
  type?: unknown;
  content?: unknown;
  isMeta?: unknown;
  isSidechain?: unknown;
  message?: { content?: unknown };
}

/** Whether one transcript line shows the session has been used: an assistant line, or a real prompt. */
export function showsUse(line: Line): boolean {
  if (line.isSidechain || (line.type !== 'user' && line.type !== 'assistant')) {
    return false;
  }
  if (line.type === 'assistant') {
    return true;
  }
  if (line.isMeta) {
    return false;
  }
  const content = line.message?.content;
  if (typeof content === 'string') {
    return hasPrompt(content);
  }
  if (!Array.isArray(content)) {
    return false;
  }
  return content.some((block: { type?: unknown; text?: unknown }) =>
    block?.type === 'image'
      ? true
      : block?.type === 'text' && typeof block.text === 'string' && hasPrompt(block.text),
  );
}

const USER_OR_ASSISTANT = /"type"\s*:\s*"(?:user|assistant)"/;

/** Whether any line of a chunk of whole transcript lines shows use. A line that isn't JSON says nothing. */
export function chunkShowsUse(chunk: string): boolean {
  return chunk.split('\n').some((text) => {
    if (!USER_OR_ASSISTANT.test(text)) {
      return false;
    }
    try {
      return showsUse(JSON.parse(text) as Line);
    } catch {
      return false;
    }
  });
}

/** Whether the transcript shows use. A partial last line (still being written) is ignored. */
async function usedIn(file: string): Promise<boolean> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK);
    let carry = Buffer.alloc(0);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, total);
      if (!bytesRead) {
        return false;
      }
      total += bytesRead;
      const all = Buffer.concat([carry, buffer.subarray(0, bytesRead)]);
      const end = all.lastIndexOf(0x0a);
      carry = end === -1 ? all : all.subarray(end + 1);
      if (end !== -1) {
        if (chunkShowsUse(all.subarray(0, end).toString('utf8'))) {
          return true;
        }
      }
      if (total >= GIVE_UP || carry.length >= GIVE_UP) {
        return true;
      }
    }
  } finally {
    await handle.close();
  }
}

interface Known {
  /** where the transcript is, null when none was found */
  file: string | null;
  size: number;
  blank: boolean;
  /** when the project folders were last searched for it (ms), for a session with no transcript */
  looked: number;
}

/** The blank check for the board's sessions, with what it has learned kept per session id. */
export class BlankSessions {
  private known = new Map<string, Known>();
  /** how many transcripts were read, for tests */
  reads = 0;

  /** Whether the session has had no prompt yet. Never rejects: a transcript it can't read counts as used. */
  async isBlank(
    projectsDir: string,
    sessionId: string,
    cwd: string,
    now: number,
  ): Promise<boolean> {
    const kept = this.known.get(sessionId);
    if (kept && !kept.blank) {
      return false;
    }
    const { file, size, looked } = await locateTranscript({
      projectsDir,
      sessionId,
      cwd,
      kept,
      now,
    });
    if (size === null || !file) {
      // `looked` moves only when a search ran, so the board's polls, which come sooner than RESCAN_MS, don't starve the next one
      this.known.set(sessionId, {
        file: null,
        size: -1,
        blank: true,
        looked,
      });
      return true;
    }
    if (kept && kept.file === file && kept.size === size) {
      return true;
    }
    let blank: boolean;
    try {
      this.reads++;
      blank = !(await usedIn(file));
    } catch {
      blank = false;
    }
    this.known.set(sessionId, { file, size, blank, looked: now });
    return blank;
  }

  /** Forgets the sessions that are no longer live. */
  keep(ids: Set<string>): void {
    forgetExcept(this.known, ids);
  }
}

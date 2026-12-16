/**
 * Session titles: Claude Code writes a session's title into its transcript as an `ai-title` line (`{"type": "ai-title",
 * "aiTitle": "…"}`), again and again as the session goes, but it does not change it, so the board prefers fresher signs
 * (a rename, then your latest prompt; see titleIn). The board titles a card by it before the registry's derived name ("sideprojects-73"). A session that has only had messages from other sessions has
 * none, and keeps the registry's name.
 *
 * It stays cheap: only the transcript's tail is read, a little first and more only when that has none; the answer is
 * kept per session id and file size, and a session with no transcript is looked for at most every RESCAN_MS.
 */
import { open } from 'node:fs/promises';
import { forgetExcept, locateTranscript } from './transcripts.ts';

/** How much of the transcript's end is read: the first span almost always has the title, the second covers long turns. */
const TAILS = [64 * 1024, 2 * 1024 * 1024];

const TITLE_LINE = /"type"\s*:\s*"(ai-title|agent-name|last-prompt)"/;

/** A prompt shorter than this ("yes", "go ahead") says nothing about what the session is doing. */
const MIN_PROMPT = 20;
const MAX_TITLE = 70;

/** A card title from a prompt: its first line, cut at a word. Null for a slash command, a pasted tag or a short reply. */
function promptTitle(prompt: string): string | null {
  const first = prompt.trim().split('\n')[0].replace(/…$/, '').replace(/\s+/g, ' ').trim();
  if (first.length < MIN_PROMPT || /^[/<[]/.test(first)) {
    return null;
  }
  if (first.length <= MAX_TITLE) {
    return first;
  }
  const cut = first.slice(0, MAX_TITLE);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), MAX_TITLE / 2)).replace(/[\s,;:.-]+$/, '')}…`;
}

interface Titles {
  named: string | null;
  prompted: string | null;
  generated: string | null;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The parsed title line, or null for one that isn't JSON (still being written) and so says nothing. */
function parsedLine(
  raw: string,
): { aiTitle?: unknown; agentName?: unknown; lastPrompt?: unknown } | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Adds the title a line carries when it is the first of its kind seen (the lines are read newest first). */
function addTitle(titles: Titles, kind: string, line: { [key: string]: unknown }): void {
  if (kind === 'agent-name') {
    titles.named = text(line.agentName) || null;
  } else if (kind === 'last-prompt') {
    titles.prompted = titles.prompted ?? promptTitle(text(line.lastPrompt));
  } else {
    titles.generated = titles.generated ?? (text(line.aiTitle) || null);
  }
}

/** The newest of each kind of title among the lines, stopping at a name. */
function readTitles(lines: string[]): Titles {
  const titles: Titles = { named: null, prompted: null, generated: null };
  for (let index = lines.length - 1; index >= 0 && !titles.named; index--) {
    const match = TITLE_LINE.exec(lines[index]);
    const line = match && parsedLine(lines[index]);
    if (match && line) {
      addTitle(titles, match[1], line);
    }
  }
  return titles;
}

/**
 * The session's title from the transcript's tail, the freshest sign first. Claude Code writes its `ai-title` early and
 * repeats it unchanged, so it goes stale as the work moves on: a name you gave it (`/rename`, an `agent-name` line) wins,
 * then your latest real prompt (a `last-prompt` line that isn't a slash command or a short reply), then the ai-title.
 * A partial first line (cut by the read) is skipped.
 */
async function titleIn(file: string, size: number): Promise<string | null> {
  const handle = await open(file, 'r');
  try {
    for (const span of TAILS) {
      const start = Math.max(0, size - span);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
      if (start > 0) {
        lines.shift();
      }
      const { named, prompted, generated } = readTitles(lines);
      const found = named ?? prompted ?? generated;
      if (found || start === 0) {
        return found;
      }
    }
    return null;
  } finally {
    await handle.close();
  }
}

interface Known {
  /** where the transcript is, null when none was found */
  file: string | null;
  size: number;
  title: string | null;
  /** when the project folders were last searched for it (ms), for a session with no transcript */
  looked: number;
}

/** The transcript titles of the board's sessions, with what it has learned kept per session id. */
export class SessionTitles {
  private known = new Map<string, Known>();
  /** how many transcripts were read, for tests */
  reads = 0;

  /** The session's latest title, or null. Never rejects: a transcript it can't read has none. */
  async titleOf(
    projectsDir: string,
    sessionId: string,
    cwd: string,
    now: number,
  ): Promise<string | null> {
    const kept = this.known.get(sessionId);
    const { file, size, looked } = await locateTranscript({
      projectsDir,
      sessionId,
      cwd,
      kept,
      now,
    });
    if (size === null || !file) {
      this.known.set(sessionId, {
        file: null,
        size: -1,
        title: null,
        looked,
      });
      return null;
    }
    if (kept && kept.file === file && kept.size === size) {
      return kept.title;
    }
    let title: string | null;
    try {
      this.reads++;
      title = await titleIn(file, size);
    } catch {
      title = null;
    }
    // a read that finds none keeps the last one found: the title doesn't go away
    title = title ?? kept?.title ?? null;
    this.known.set(sessionId, { file, size, title, looked: now });
    return title;
  }

  /** Forgets the sessions that are no longer live. */
  keep(ids: Set<string>): void {
    forgetExcept(this.known, ids);
  }
}

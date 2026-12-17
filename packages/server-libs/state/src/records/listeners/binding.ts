/** Only the session that owns the agent can `SendMessage` it, so only a wait running in that session relays, whatever it covers. */
import { readJson, writeJsonAtomic } from '@once-upon-a-diff/adapters/stores/fs/json-file';
import { readSettings, stateFile, stateFileToWrite } from '@once-upon-a-diff/foundation/settings';
import { STORY_ID_RE } from '@once-upon-a-diff/terms/patterns';
import { BINDING_FRESH_MS } from '@once-upon-a-diff/terms/liveness';
import { sessionProcess } from '@once-upon-a-diff/adapters/claude-sessions/registry-process';
import { removeFile } from '@once-upon-a-diff/adapters/stores/fs/files';

export interface Binding {
  agent: string;
  session: string | null;
  at: string;
}

/** An agent name as a brief gives it: short and kebab-case, safe to print into an instruction. */
export const AGENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const BINDING = 'agent.json';
const fileOf = (home: string, story: string) => stateFile(home, story, BINDING);

/** The story's binding as saved, whatever its age, or null. */
export function readBinding(home: string, story: string | null | undefined): Binding | null {
  if (!STORY_ID_RE.test(String(story || ''))) {
    return null;
  }
  const saved = readJson<Partial<Binding> | null>(fileOf(home, story as string), null);
  if (!saved || typeof saved.agent !== 'string' || !AGENT_RE.test(saved.agent)) {
    return null;
  }
  return {
    agent: saved.agent,
    session: typeof saved.session === 'string' && saved.session ? saved.session : null,
    at: typeof saved.at === 'string' ? saved.at : new Date(0).toISOString(),
  };
}

/** Binds the story to the agent, owned by `session` (null when unknown). */
export function writeBinding(
  home: string,
  story: string,
  { agent, session }: { agent: string; session: string | null },
  now = Date.now(),
): Binding {
  if (!STORY_ID_RE.test(String(story || ''))) {
    throw new Error(`not a story id: ${story}`);
  }
  if (!AGENT_RE.test(agent)) {
    throw new Error(`--agent is the agent's name, like ou-fix-thing (letters, digits, . _ -)`);
  }
  const binding = { agent, session, at: new Date(now).toISOString() };
  writeJsonAtomic(stateFileToWrite(home, story, BINDING), binding);
  return binding;
}

/** Removes the story's binding. True when there was one. */
export function clearBinding(home: string, story: string): boolean {
  if (!STORY_ID_RE.test(String(story || ''))) {
    return false;
  }
  const had = !!readBinding(home, story);
  removeFile(fileOf(home, story));
  return had;
}

/** What was last found for a session, kept briefly: a panel pulses every few seconds and each asks. */
const SESSION_CACHE_MS = 2000;
const found = new Map<string, { at: number; live: boolean }>();

/** Forgets what was found about sessions (a session that just started, or a test). */
export const forgetSessions = (): void => found.clear();

/** A file counts only while its pid is alive and is the process that wrote it (a pid can be reused). */
export function sessionLive(home: string, session: string, now = Date.now()): boolean {
  const key = `${readSettings(home).board.sessionsDir}\0${session}`;
  const cached = found.get(key);
  if (cached && now - cached.at < SESSION_CACHE_MS) {
    return cached.live;
  }
  const live = sessionProcess(readSettings(home).board.sessionsDir, session) !== null;
  found.set(key, { at: now, live });
  return live;
}

export function activeBinding(
  home: string,
  story: string | null | undefined,
  now = Date.now(),
): Binding | null {
  const binding = readBinding(home, story);
  if (!binding || !binding.session) {
    return null;
  }
  if (now - (Date.parse(binding.at) || 0) > BINDING_FRESH_MS) {
    return null;
  }
  return sessionLive(home, binding.session) ? binding : null;
}

/** The owner session relayed a question: the binding is in use, so its age starts again. */
export function touchBinding(home: string, story: string, now = Date.now()): void {
  const binding = readBinding(home, story);
  if (binding) {
    writeJsonAtomic(stateFileToWrite(home, story, BINDING), {
      ...binding,
      at: new Date(now).toISOString(),
    });
  }
}

/** The session this process runs under (a subagent has its parent's), or null. */
export const ownSession = (): string | null => process.env.CLAUDE_CODE_SESSION_ID || null;

export function relayBinding(
  home: string,
  story: string,
  session: string | null = ownSession(),
  now = Date.now(),
): Binding | null {
  const binding = activeBinding(home, story, now);
  return binding && session && binding.session === session ? binding : null;
}

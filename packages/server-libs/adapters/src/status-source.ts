import type { BoardStatus } from '@once-upon-a-diff/contracts/types';
import type { LiveSession } from './claude-sessions/live-sessions.ts';

/** What a source knows about one session. */
export interface SourceStatus {
  status: BoardStatus;
  detail: string | null;
  /** an iTerm2 tab holds this session (iTerm knows its tty): Open in iTerm and typing can reach it */
  tab?: boolean;
}

export interface StatusSource {
  name: 'registry';
  /** Statuses by session id. Never rejects: a source that can't answer gives an empty map. */
  statuses(sessions: LiveSession[]): Promise<Map<string, SourceStatus>>;
}

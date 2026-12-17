// No DOM or Preact here, so node tests can use it.
import { clockTime, minutesSince } from '@once-upon-a-diff/terms/time';
import type { StoryRequest } from '@once-upon-a-diff/contracts/types';

const DOING: Record<StoryRequest['kind'], string> = {
  build: 'Building the story for you…',
  update: 'Updating the story for you…',
  rebuild: 'Rebuilding the story for you…',
  fix: 'Fixing the code for you…',
};

export function requestLine(
  request: StoryRequest | null | undefined,
  now = Date.now(),
): { text: string; detail: string } | null {
  if (!request) {
    return null;
  }
  const asked = clockTime(request.requested_at);
  if (request.state === 'queued') {
    return {
      text: 'Waiting for a Claude session to pick this up…',
      detail: asked ? `asked at ${asked}` : '',
    };
  }
  const minutes = minutesSince(request.claimed_at || request.requested_at, now);
  const started = clockTime(request.claimed_at || request.requested_at);
  const detail = [
    started &&
      `started ${started}${minutes !== null && minutes >= 1 ? ` (${minutes} min ago)` : ''}`,
    request.claimed_by,
  ]
    .filter(Boolean)
    .join(', ');
  return { text: DOING[request.kind], detail };
}

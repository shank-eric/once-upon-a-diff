// `__Host-` makes the browser require Secure, Path=/ and no Domain, so the cookie belongs to one host.
// A request authenticated by cookie alone must also carry an allowed Origin if it writes (api-call.ts).
import type { IncomingMessage } from 'node:http';

export const COOKIE_NAMES = { board: '__Host-ou-board' } as const;
// A cookie lifetime in seconds (30 days), not a retention window: it stays out of terms/retention.
const MAX_AGE_S = 30 * 24 * 3600;

/** The request's cookies, by name. */
export function cookiesOf(req: IncomingMessage): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const equals = part.indexOf('=');
    if (equals > 0) {
      jar[part.slice(0, equals).trim()] = part.slice(equals + 1).trim();
    }
  }
  return jar;
}

/** A Set-Cookie value that keeps the key for the host. */
export const cookieFor = (name: string, key: string): string =>
  `${name}=${key}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`;

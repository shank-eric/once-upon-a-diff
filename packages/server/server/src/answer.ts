import { type IncomingMessage } from 'node:http';
import { HttpError } from './request.ts';
import type { Send } from './types.ts';

/** One request: the checks of who is asking, then the page, the session routes or an API call. */
export function requestAnswerer({
  checkSource,
  checkOrigin,
  servePage,
  startSession,
  handshake,
  apiCall,
}: {
  checkSource: (req: IncomingMessage, port: number) => void;
  checkOrigin: (req: IncomingMessage, port: number) => void;
  servePage: (req: IncomingMessage, pathname: string, send: Send) => boolean;
  startSession: (req: IncomingMessage, origin: string | undefined, send: Send) => Promise<void>;
  handshake: (req: IncomingMessage, port: number, send: Send) => Promise<void>;
  apiCall: (req: IncomingMessage, url: URL, send: Send) => Promise<unknown>;
}) {
  /** One request: the page, the session routes or an API call; a refusal is thrown. */
  async function answer(req: IncomingMessage, send: Send, port: number): Promise<unknown> {
    checkSource(req, port);
    const url = new URL(req.url as string, `http://127.0.0.1:${port}`);
    const pathname = url.pathname;
    checkOrigin(req, port);
    if (servePage(req, pathname, send)) {
      return;
    }
    if (req.method === 'POST' && pathname === '/auth/session') {
      return await startSession(req, req.headers.origin, send);
    }
    if (req.method === 'POST' && pathname === '/auth/handshake') {
      return await handshake(req, port, send);
    }
    if (!pathname.startsWith('/api/')) {
      throw new HttpError(404, 'not found', 'no_route');
    }
    return await apiCall(req, url, send);
  }

  return answer;
}

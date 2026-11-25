import { type IncomingMessage } from 'node:http';
import { createHmac } from 'node:crypto';
import { HttpError, sameToken, readBody } from './request.ts';
import { COOKIE_NAMES, cookieFor } from './session-cookie.ts';
import { parseBody } from './validate.ts';
import { PAGE_KEY_PREFIX, boardKey } from '@once-upon-a-diff/state/records/page-links/page-key';
import type { Send } from './types.ts';

/** The two routes that take no token: a page on an allowed host name starts its session, and the extension's worker checks this is the bridge. */
export function sessionRoutes({
  token,
  allowedHostOf,
}: {
  token: string;
  allowedHostOf: (req: IncomingMessage) => string | null;
}) {
  /**
   * POST /auth/session {key}: a page on an allowed host name hands over the key from its link's #fragment, and the answer
   * sets the cookie that keeps it for that host. The key has to be the board's page key (the bridge's token
   * and a story's key don't qualify), and the request has to come from that host's own page.
   */
  async function startSession(req: IncomingMessage, origin: string | undefined, send: Send) {
    const host = allowedHostOf(req);
    if (!host) {
      // on the bridge's own address there is no https cookie to set: the page keeps its key in the fragment
      send(200, { cookie: false });
      return;
    }
    if (origin !== `https://${host}` && origin !== `http://${host}`) {
      throw new HttpError(403, 'origin not allowed');
    }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      throw new HttpError(415, 'send application/json');
    }
    const { key } = parseBody('authSession', await readBody(req));
    let name: string | null = null;
    if (key.startsWith(PAGE_KEY_PREFIX) && sameToken(key, boardKey(token))) {
      name = COOKIE_NAMES.board;
    }
    if (!name) {
      throw new HttpError(403, "that key isn't the board's");
    }
    if (origin !== `https://${host}`) {
      // a page on plain http is let in, but a browser refuses a Secure __Host- cookie there: say there is none, so the page keeps its key
      send(200, { cookie: false });
      return;
    }
    send(200, { cookie: true }, undefined, { 'Set-Cookie': cookieFor(name, key) });
  }

  /**
   * Proves to the extension's worker that this is the bridge before it sends the token: the HMAC, keyed by the token, of
   * the worker's fresh nonce and this port (so a program on another port can't relay a nonce to the real bridge). It
   * keeps no state: the worker never reuses a nonce, so an old proof is of no use.
   */
  async function handshake(req: IncomingMessage, port: number, send: Send) {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      throw new HttpError(415, 'send application/json');
    }
    const { nonce } = parseBody('authHandshake', await readBody(req));
    const proof = createHmac('sha256', token)
      .update(`once-upon-handshake:${port}:${nonce}`)
      .digest('hex');
    send(200, { proof });
  }

  return { startSession, handshake };
}

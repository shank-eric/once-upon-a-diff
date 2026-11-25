import { type IncomingMessage } from 'node:http';
import { HttpError, originAllowed } from './request.ts';
import { nonLoopbackClient } from './client-address.ts';
import { readSettings } from '@once-upon-a-diff/foundation/settings';

/** The checks on who is asking: the Host the request names, the machine it comes from, and its Origin. */
export function hostChecks({
  home,
  extensionOrigins,
}: {
  home: string;
  extensionOrigins: Set<string>;
}) {
  /** The Host the request names when it is one of config.json's allowed_hosts (read on each request), else null. */
  function allowedHostOf(req: IncomingMessage): string | null {
    const host = String(req.headers.host || '').toLowerCase();
    return readSettings(home).allowedHosts.includes(host) ? host : null;
  }

  /** Refuses a request for another host, or from another machine. */
  function checkSource(req: IncomingMessage, port: number): void {
    const host = String(req.headers.host || '').toLowerCase();
    // the bridge's own address, or a name allowed in config.json (allowed_hosts) that a proxy forwards: exact names only
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}` && !allowedHostOf(req)) {
      throw new HttpError(421, 'wrong host');
    }
    // this machine only: a proxy here forwards a LAN client with its address in a header (silent: nothing logged)
    if (nonLoopbackClient(req)) {
      throw new HttpError(403, 'this bridge answers this machine only');
    }
  }

  /** Refuses a request whose Origin is not this extension or one of the bridge's own pages. */
  function checkOrigin(req: IncomingMessage, port: number): void {
    const origin = req.headers.origin;
    if (origin && !originAllowed(origin, port, extensionOrigins, allowedHostOf(req))) {
      throw new HttpError(
        403,
        origin.startsWith('chrome-extension://')
          ? `origin not allowed: add ${origin.slice('chrome-extension://'.length)} to extension_ids in ~/.once-upon/config.json if it's your copy of Once Upon a Diff`
          : 'origin not allowed',
      );
    }
  }

  return { allowedHostOf, checkSource, checkOrigin };
}

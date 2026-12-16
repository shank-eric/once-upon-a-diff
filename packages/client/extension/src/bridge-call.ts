/*
 * The service worker's one call to the bridge on http://127.0.0.1:<port>, and the check that comes before the token goes
 * out: the bridge must prove it knows the token (POST /auth/handshake), so a program that took the port while the bridge
 * was down never sees it. The worker (entrypoints/background.ts) is the only caller.
 */
import { matchRoute } from '@once-upon-a-diff/bridge-client/client';
import { proveBridge, type ProofDeps } from './bridge-proof.ts';
import { EXTENSION_ROUTES } from './bridge-routes.ts';
import type { BridgeSettings } from './settings.ts';
import type { BridgeReply, BridgeRequest } from './content/bridge.ts';

const METHODS = new Set(['GET', 'POST']);
/** What the caller supplies, so a test can stand in the network, the stored settings and the crypto. */
export interface BridgeCallDeps extends ProofDeps {
  getSettings: () => Promise<BridgeSettings>;
}

const isExtensionCall = (method: string, path: unknown) =>
  METHODS.has(method) && typeof path === 'string' && !!matchRoute(method, path, EXTENSION_ROUTES);

const parseJson = (text: string): { error?: string } | null => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const replyOf = (res: Response, json: { error?: string } | null): BridgeReply => ({
  ok: res.ok,
  status: res.status,
  body: json,
  error: res.ok ? null : (json && json.error) || `HTTP ${res.status}`,
});

/**
 * `callBridge` bound to its deps. Every call that carries the token is preceded by its own proof, never a remembered one:
 * the bridge may have restarted since the last call, and something else may hold the port now.
 */
export function createBridgeCaller({ fetch, getSettings, crypto }: BridgeCallDeps) {
  return async function callBridge(
    { method = 'GET', path, body }: BridgeRequest,
    override: BridgeSettings | null,
    signal?: AbortSignal,
  ): Promise<BridgeReply> {
    // only a call to one of the routes the extension makes (bridge-routes.ts), with its method: the token goes with nothing else
    if (!isExtensionCall(method, path)) {
      return { ok: false, status: 0, error: 'bad request' };
    }
    // the options page can test the values in its form before they're saved
    const { port: given, token } = override || (await getSettings());
    const port = Number(given);
    if (!token) {
      return { ok: false, status: 0, error: 'not-configured' };
    }
    try {
      const refused = await proveBridge({ fetch, crypto }, port, token, signal);
      if (refused) {
        return { ok: false, status: 0, error: refused };
      }
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        cache: 'no-store',
        credentials: 'omit',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return replyOf(res, parseJson(await res.text()));
    } catch {
      return { ok: false, status: 0, error: 'unreachable' };
    }
  };
}

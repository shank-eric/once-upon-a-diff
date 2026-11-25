/*
 * The handshake that comes before the token goes out: the bridge must prove it knows the token (POST /auth/handshake), so a
 * program that took the port while the bridge was down never sees it. bridge-call.ts runs it before every call.
 */
/** What the proof needs from the network and the crypto, so a test can stand in both. */
export interface ProofDeps {
  fetch: typeof fetch;
  crypto: Crypto;
}

const enc = new TextEncoder();
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** null when the listener on `port` proved it knows `token`, else the error to answer with. */
export async function proveBridge(
  { fetch, crypto }: ProofDeps,
  port: number,
  token: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const res = await fetch(`http://127.0.0.1:${port}/auth/handshake`, {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce }),
  });
  if (res.status === 404) {
    return 'bridge-too-old'; // a bridge from before the handshake has no such route
  }
  let proof: unknown = null;
  try {
    const body = (await res.json()) as { proof?: unknown; error?: unknown };
    if (res.ok) {
      proof = body.proof;
    } else if (typeof body.error === 'string' && body.error) {
      // a refusal the bridge words itself (a 403 for an origin not in extension_ids, a 421): no token went out, so show it
      return body.error;
    }
  } catch {
    proof = null;
  }
  if (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) {
    return 'not-the-bridge';
  }
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(token),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const given = Uint8Array.from(proof.match(/../g) as string[], (pair) => parseInt(pair, 16));
  // subtle.verify compares in constant time
  const same = await crypto.subtle.verify(
    'HMAC',
    key,
    given,
    enc.encode(`once-upon-handshake:${port}:${nonce}`),
  );
  return same ? null : 'not-the-bridge';
}

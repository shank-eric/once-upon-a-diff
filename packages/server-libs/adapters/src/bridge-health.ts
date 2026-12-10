/*
 * The one call anything in this repo's CLI or core makes to the running bridge: the doctor's health check. The CLI never calls
 * the server (ADR-15); it reads and writes the shared files through core, and `orchestration/bridge/doctor.ts` is the one file
 * that imports this one (the depcruise rule `health-check-is-the-doctors`). packages/server/bridge/test/cli-never-calls-server.test.ts
 * keeps any other file in cli or core from reaching the bridge by fetch, a socket, a signal or a program.
 */

/** The health reply: the bridge's name and version, and the board invariant problems found on the board it last built (ADR-26). */
export type HealthBody = { name?: string; version?: string; board_problems?: string[] };
type HealthAnswer = { status: number; body: HealthBody | null };

/**
 * The bridge's /api/health answer, or null when nothing answered within 2s. This stays an HTTP call on purpose: it is
 * the one check that walks the same road as the browser (127.0.0.1, the port, the token), and a 401 can only come from
 * the running bridge, which holds the token it started with. Everything else on this machine that isn't a browser reads
 * and writes files and stores instead.
 */
export async function fetchHealth(
  port: number,
  token: string | undefined,
): Promise<HealthAnswer | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2000),
    });
    const body = (await response.json().catch(() => null)) as HealthAnswer['body'];
    return { status: response.status, body };
  } catch {
    return null;
  }
}

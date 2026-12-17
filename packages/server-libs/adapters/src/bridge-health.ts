/* Only orchestration/bridge/doctor.ts imports this. */

/** The health reply: the bridge's name and version, and the board invariant problems found on the board it last built (ADR-26). */
export type HealthBody = { name?: string; version?: string; board_problems?: string[] };
type HealthAnswer = { status: number; body: HealthBody | null };

/** HTTP on purpose: a 401 can only come from the running bridge. */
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

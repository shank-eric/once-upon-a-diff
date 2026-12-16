/*
 * The code a bridge error carries beside its message, so a caller decides what to do from the code and never from the
 * message's words. The bridge answers every non-2xx with `{error, code}`. Most codes follow the HTTP status
 * (`codeOfStatus`); the exception is `no_route`, a 404 for a path the bridge has no route for, which is how a panel finds
 * out the bridge is older than it. An older bridge sends no code, so `replyCode` falls back on the status.
 */

export const ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'no_route',
  'bad_request',
  'method_not_allowed',
  'conflict',
  'rate_limited',
  'bad_gateway',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const CODE_OF_STATUS: Record<number, ErrorCode> = {
  400: 'bad_request',
  413: 'bad_request',
  415: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  421: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  429: 'rate_limited',
  502: 'bad_gateway',
};

/** The code for an HTTP status, when the bridge names none. */
export const codeOfStatus = (status: number): ErrorCode => CODE_OF_STATUS[status] ?? 'internal';

const isCode = (value: unknown): value is ErrorCode =>
  typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);

/**
 * The code of a failed reply: the bridge's own `body.code` when it is one we know, else the status's.
 */
export function replyCode(reply: { status: number; body?: unknown }): ErrorCode {
  const sent = (reply.body as { code?: unknown } | null | undefined)?.code;
  return isCode(sent) ? sent : codeOfStatus(reply.status);
}

/** Whether the failed reply carries a code the bridge sent (a newer bridge), not one worked out from its status. An older bridge's 404 can be a route miss. */
export const hasCode = (reply: { body?: unknown }): boolean =>
  isCode((reply.body as { code?: unknown } | null | undefined)?.code);

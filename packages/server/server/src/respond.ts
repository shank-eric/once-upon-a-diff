import { type ServerResponse } from 'node:http';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { codeOfStatus } from '@once-upon-a-diff/terms/error-code';
import { HttpError } from './request.ts';
import type { Send } from './types.ts';

/** The `send` of one response: the status and body, with the headers every answer has. */
export function senderFor(res: ServerResponse): Send {
  return (status, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : (body as string | Buffer));
  };
}

/** The status a thrown error answers with: an HttpError carries its own, so does a BoardError (foundation/src/errors.ts). */
function statusOfError(caught: unknown): number {
  const carried =
    caught instanceof HttpError || caught instanceof BoardError
      ? caught.status
      : (caught as { status?: number }).status;
  return carried || 500;
}

/** Answers a thrown error with its status and message; a 500 is logged. Nothing is sent once the answer has started. */
export function answerError(
  caught: unknown,
  res: ServerResponse,
  send: Send,
  log: (line: string) => void,
): void {
  const err = caught as Error;
  const status = statusOfError(caught);
  if (status === 500) {
    log(err.stack || String(err));
  }
  if (!res.headersSent) {
    // a 413's body may still be arriving: close once the answer is out rather than read the rest
    const extra: Record<string, string> = status === 413 ? { Connection: 'close' } : {};
    const code = caught instanceof HttpError && caught.code ? caught.code : codeOfStatus(status);
    send(status, { error: err.message || String(err), code }, undefined, extra);
  }
}

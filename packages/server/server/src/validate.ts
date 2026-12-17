// A body that fails its schema never changes which of 401, 403, 404, 413 or 415 a caller gets: it is parsed after the guards in api-call.ts.
import { checkBody, type BodyName, type Checked } from '@once-upon-a-diff/contracts/schemas';
import { HttpError } from './request.ts';

/** The body as its schema reads it, or a 400 with the schema's message. */
export function parseBody<Name extends BodyName>(
  name: Name,
  body: unknown,
): Extract<Checked<Name>, { ok: true }>['output'] {
  const checked = checkBody(name, body);
  if (!checked.ok) {
    throw new HttpError(400, checked.message);
  }
  return checked.output;
}

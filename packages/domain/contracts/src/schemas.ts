/* Server side only: it imports valibot; routes.ts takes the types by `import type`. */
import { safeParse, type InferOutput } from 'valibot';
import { BRIDGE_BODIES, BRIDGE_MESSAGES } from './bridge/schemas.ts';
import { STORY_BODIES, STORY_MESSAGES } from './story/schemas.ts';
import { BOARD_BODIES, BOARD_MESSAGES } from './board/schemas.ts';
import { GITHUB_BODIES, GITHUB_MESSAGES } from './github/schemas.ts';

// The order is the one the bodies have always had (the extension's refresh body comes last), which a test pins.
export const BODIES = {
  ...BRIDGE_BODIES,
  ...STORY_BODIES,
  ...BOARD_BODIES,
  ...GITHUB_BODIES,
};

export type BodyName = keyof typeof BODIES;

const FIELD_MESSAGES: Partial<Record<BodyName, Record<string, string>>> = {
  ...BRIDGE_MESSAGES,
  ...STORY_MESSAGES,
  ...BOARD_MESSAGES,
  ...GITHUB_MESSAGES,
};

/** What checkBody says: the body as the schema reads it, or why it can't. */
export type Checked<Name extends BodyName> =
  { ok: true; output: InferOutput<(typeof BODIES)[Name]> } | { ok: false; message: string };

export function checkBody<Name extends BodyName>(name: Name, body: unknown): Checked<Name> {
  const result = safeParse(BODIES[name], body);
  if (result.success) {
    return { ok: true, output: result.output as InferOutput<(typeof BODIES)[Name]> };
  }
  const [issue] = result.issues;
  const field = String(issue.path?.[0]?.key ?? '');
  const said = FIELD_MESSAGES[name]?.[field];
  if (said) {
    return { ok: false, message: said };
  }
  const where = (issue.path || []).map((step) => String(step.key)).join('.') || 'the body';
  return {
    ok: false,
    message: issue.message.startsWith('Invalid ') ? `${where} is not valid` : issue.message,
  };
}

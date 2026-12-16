import {
  minLength,
  nullable,
  optional,
  pipe,
  regex,
  safeParse,
  string,
  type GenericSchema,
} from 'valibot';
import {
  BACKLOG_ID_RE,
  CARD_BRANCH_RE,
  REPO_RE,
  STORY_ID_RE,
} from '@once-upon-a-diff/terms/patterns';
import { SHA_RE } from '@once-upon-a-diff/terms/text';

export const problemsOf = (schema: GenericSchema, value: unknown): string[] => {
  const result = safeParse(schema, value);
  return result.success
    ? []
    : result.issues.map(
        (issue) =>
          `${issue.path?.map((step) => String(step.key)).join('.') || 'the value'}: ${issue.message}`,
      );
};

/** Absent, null or valid: what a writer gives for an optional field. */
export const maybe = <S extends GenericSchema>(schema: S) => optional(nullable(schema));
export const matches = (pattern: RegExp, what: string) =>
  pipe(string(), regex(pattern, `is not ${what}`));

/** What every writer stamps its time with (`toISOString`). */
export const time = matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'an ISO time');
export const repo = matches(REPO_RE, 'owner/name');
export const card = matches(BACKLOG_ID_RE, 'a card id (bl_...)');
export const branch = matches(CARD_BRANCH_RE, 'a branch name');
export const sha = matches(SHA_RE, 'a commit id');
export const story = matches(STORY_ID_RE, 'a story id');
export const text = string();
export const absolute = matches(/^\/.+/, 'an absolute path');
export const filled = pipe(string(), minLength(1, 'is empty'));

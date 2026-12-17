import { randomBytes } from 'node:crypto';

export const newId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

/** A fresh run id: `r_` and 10 hex digits. */
export const newRunId = (): string => `r_${randomBytes(5).toString('hex')}`;

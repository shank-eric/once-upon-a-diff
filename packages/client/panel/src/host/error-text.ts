export const errorText = (err: unknown) =>
  err && (err as Error).message ? (err as Error).message : err;

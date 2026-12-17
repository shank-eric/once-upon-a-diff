import path from 'node:path';

export function checkWrite(
  file: string,
  value: unknown,
  read: (value: unknown) => unknown,
  strict?: (value: unknown) => string[],
): void {
  const name = path.basename(file);
  const shown = () => JSON.stringify(value).slice(0, 300);
  if (read(value) === null) {
    throw new Error(`${name}: refused, no reader would take this line: ${shown()}`);
  }
  const problems = strict?.(value) ?? [];
  if (problems.length) {
    throw new Error(`${name}: refused, ${problems.join('; ')}: ${shown()}`);
  }
}

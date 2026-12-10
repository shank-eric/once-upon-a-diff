/*
 * A stand-in for a repo's Cypress spec, for the tests of the `cypress` shot engine: a small .mjs a test runs as the recipe's
 * `command`. It reads the screens in $ONCE_UPON_SHOTS_INPUT and leaves a copy of `--png FILE` as `<name>.png` under
 * $ONCE_UPON_SHOTS_DIR/spec.cy.ts/, the way Cypress nests its screenshots. Flags (after `--png`): `--skip NAME` leaves that
 * screen out, `--failed NAME` leaves `NAME (failed).png` instead, `--alerts NAME=TEXT` writes a sidecar `NAME.json` with those
 * alerts, `--print TEXT` prints a line, `--env FILE` writes the env vars it was given, `--exit N` ends with that code, and
 * `--hang` writes nothing and never ends (it needs the engine's limit to stop it).
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const SOURCE = `
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const all = (flag) => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
const one = (flag) => all(flag)[0];
if (args.includes('--hang')) {
  setInterval(() => undefined, 1000);
} else {
  const input = JSON.parse(readFileSync(process.env.ONCE_UPON_SHOTS_INPUT, 'utf8'));
  const suite = path.join(process.env.ONCE_UPON_SHOTS_DIR, 'spec.cy.ts');
  mkdirSync(suite, { recursive: true });
  for (const { name } of input.screens) {
    if (all('--skip').includes(name)) continue;
    const failed = all('--failed').includes(name);
    copyFileSync(one('--png'), path.join(suite, failed ? 'suite -- ' + name + ' (failed).png' : name + '.png'));
  }
  for (const pair of all('--alerts')) {
    const [name, text] = pair.split('=');
    writeFileSync(path.join(suite, name + '.json'), JSON.stringify({ alerts: text }));
  }
  if (one('--print')) console.log(one('--print'));
  if (one('--env')) {
    const names = ['ONCE_UPON_SHOTS_INPUT', 'ONCE_UPON_SHOTS_DIR', 'ONCE_UPON_SHOTS_BASE_URL', 'CYPRESS_ONCE_UPON_SHOTS_INPUT', 'CYPRESS_ONCE_UPON_SHOTS_DIR', 'CYPRESS_ONCE_UPON_SHOTS_BASE_URL'];
    writeFileSync(one('--env'), JSON.stringify({ cwd: process.cwd(), input, ...Object.fromEntries(names.map((n) => [n, process.env[n]])) }));
  }
  process.exit(Number(one('--exit') ?? 0));
}
`;

/** Writes the fake spec into `dir`; returns the shell command that runs it with `args` (a PNG for `--png`, then flags). */
export function fakeCypressCommand(dir: string, args: string): string {
  const file = path.join(dir, 'fake-cypress.mjs');
  writeFileSync(file, SOURCE);
  return `node ${JSON.stringify(file)} ${args}`;
}

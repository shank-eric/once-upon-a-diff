/** Plain JavaScript so an older Node can run it (Node 20 dies on a .ts file with an unhelpful error). */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MIN_NODE_MAJOR = 24;

/** @type {(version?: string, execPath?: string) => string | null} */
export function nodeVersionProblem(version = process.versions.node, execPath = process.execPath) {
  const major = Number.parseInt(String(version).replace(/^v/, ''));
  if (major >= MIN_NODE_MAJOR) {
    return null;
  }
  return (
    `Once Upon a Diff needs Node ${MIN_NODE_MAJOR} or newer (found v${String(version).replace(/^v/, '')} at ${execPath}). ` +
    `Run \`fnm use\` or \`nvm use\` in the once-upon-a-diff repo (its .nvmrc says ${MIN_NODE_MAJOR}), ` +
    `or put \`fnm exec --using=${MIN_NODE_MAJOR}\` in front of the command.`
  );
}

/** Prints the problem and exits 1 when this Node is too old. */
export function requireNode() {
  const problem = nodeVersionProblem();
  if (problem) {
    process.stderr.write(`${problem}\n`);
    process.exit(1);
  }
}

const self = fileURLToPath(import.meta.url);
let main = '';
try {
  main = process.argv[1] ? realpathSync(process.argv[1]) : '';
} catch {
  // not a file (node -e, a REPL): not run on its own
}
if (main === self) {
  requireNode();
}

import { readdirSync } from 'node:fs';
import path from 'node:path';

/** The code the bridge process can load: coverage can say a file here never ran. The rest (browser code) has action counts only. */
const NODE_SCOPE = [
  'packages/server-libs/adapters/src/',
  'packages/server-libs/foundation/src/',
  'packages/server-libs/stories/src/',
  'packages/server-libs/usage/src/',
  'packages/server-libs/state/src/',
  'packages/server-libs/core/src/',
  'packages/server-libs/board/src/',
  'packages/server/server/src/',
  'packages/server/cli/src/',
  'packages/domain/contracts/src/',
  'skills/',
];
const SKIP_DIR = new Set(['node_modules', 'vendor', 'test', 'build', '.output', 'dist']);

/** The files of the checkout the coverage could speak about, relative to it. */
export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIR.has(entry.name) && !entry.name.startsWith('.')) {
          walk(path.join(dir, entry.name));
        }
      } else if (/\.(ts|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        out.push(path.join(dir, entry.name));
      }
    }
  };
  for (const start of ['packages', 'skills']) {
    try {
      walk(start);
    } catch {
      /* no such folder in this checkout */
    }
  }
  return out.filter(
    (file) =>
      file.includes('/src/') ||
      file.startsWith('skills/') ||
      file.includes('/bin/') ||
      file.includes('/public/'),
  );
}

/** Run before the counting starts (UNMEASURED in usage/src/adapters/session.ts), so never reported: it sat in bridge/bin, outside the scope, before the split. */
const NOT_REPORTED = ['packages/server-libs/foundation/src/node-version.mjs'];
export const inNodeScope = (file: string) =>
  NODE_SCOPE.some((prefix) => file.startsWith(prefix)) && !NOT_REPORTED.includes(file);

/*
 * The one home for which package, layer or region may import which, and for import cycles (`yarn depcruise`, run by
 * `yarn lint`). See AGENTS.md "Structure". It sees the whole graph, so an import through a re-export still counts.
 * ESLint keeps style and configs/eslint.side-effects.mjs (only an adapter runs a program, writes a file or reaches the network).
 * Source only: tests, scripts and config cross packages on purpose, so they are not cruised.
 *
 * The browser imports its modules by URL (`/assets/panel/shell/overlay/index.ts`). The bridge serves them from the packages, and
 * configs/tsconfig.depcruise.json maps each URL back to its file (the same `paths` as packages/client/web/public/tsconfig.json, except that the pages' own files are listed one by one, not by
 * an /assets/* catch-all, so /assets/vendor/preact.mjs resolves to nothing: the one Preact is /assets/preact.mjs; a new top-level page
 * needs a line there), so the cruise takes that tsconfig to resolve them. A package import (`@once-upon-a-diff/panel/shell/overlay/index`) resolves through the workspace
 * symlink and the package's `exports`.
 * Its `paths` are relative to the repo root, not to configs/: depcruise resolves them against the folder it runs from (`yarn depcruise` runs at the root).
 *
 * Packages and layers, as paths from the repo root (a rule's `from`/`to` match these):
 *   the engine, bottom to top (configs/layers.mjs, the one list): adapters (every side effect), foundation, stories, state,
 *   core, board (packages/server-libs/<name>/src). A package imports only the ones under it. state keeps two tiers inside it (records, then
 *   queues) and core two (features, then orchestration), whose folders never import each other. usage (packages/server-libs/usage/src) sits
 *   beside the stack: it imports adapters and foundation, and only the apps and the shell import it. board is the server's
 *   alone
 *   server   packages/server/server/src (the HTTP app, with routes/) and cli packages/server/cli/src (the CLI): apps over the engine, apart from each other
 *   bridge   packages/server/bridge (the shell): bin/once-upon.ts is the one file that knows both apps, instrumentation (the usage probe
 *            the entry shims preload) and the integration tests. BRIDGE below is the whole server side: the shell, the engine and both apps
 *   web      packages/client/web/public (the pages, an app)
 *   extension packages/client/extension/src (an app)
 *   panel, github-page, bridge-client, ui-kit, contracts, terms (imports nothing), test-kit
 */

import { fileURLToPath } from 'node:url';
import { regionRules, boardSharedRule } from './depcruise/region-rules.mjs';
import { engineRules } from './depcruise/engine-rules.mjs';
import { clientRules } from './depcruise/client-rules.mjs';
import { groupRules } from './depcruise/group-rules.mjs';

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'a cycle between modules: break it by moving what both need into a third module',
      severity: 'error',
      from: {},
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },

    ...regionRules,
    boardSharedRule,
    ...engineRules,
    ...clientRules,
    ...groupRules,
  ],
  options: {
    // the vendored files are leaves: an import of one is a dependency the rules see, but its own imports are not followed
    doNotFollow: { path: 'node_modules|/vendor/' },
    tsConfig: { fileName: fileURLToPath(new URL('./tsconfig.depcruise.json', import.meta.url)) },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.mjs', '.js', '.json'],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};

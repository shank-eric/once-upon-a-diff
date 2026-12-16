import { PACKAGES, TIERS } from '../layers.mjs';
import {
  BRIDGE,
  SHELL,
  SERVER,
  CLI,
  ROUTES,
  srcOf,
  ENGINE,
  ADAPTERS,
  USAGE,
  USAGE_ADAPTERS,
  NOT_ADAPTERS,
  HEALTH_CHECK,
  GH_ADAPTER,
  GH_WRAPPER,
  DOCTOR,
  ROUTE_TABLE,
  WEB,
  EXTENSION,
  PANEL,
  GITHUB_PAGE,
  BRIDGE_CLIENT,
  UI_PKG,
  CONTRACTS,
  TERMS,
  TEST_KIT,
  INSTRUMENTATION,
  SKILLS,
  ONCE_UPON_ENTRY,
  rule,
} from './shared.mjs';

export const engineRules = [
  // the engine (configs/layers.mjs), bottom to top, and the two apps over it. A package imports only the ones under it; usage
  // is beside them (usage-for-apps-only), and board is the server's alone
  rule(
    'adapters-are-bottom',
    'the adapters sit below every other engine package: they import none of them',
    { path: ADAPTERS },
    { path: srcOf(PACKAGES.slice(1)) },
  ),
  ...PACKAGES.slice(1, -1).map((name, index) =>
    rule(
      `${name}-imports-only-below`,
      `an engine package imports only the packages under it: ${name} never imports ${PACKAGES.slice(index + 2).join(', ')}`,
      { path: srcOf([name]) },
      { path: srcOf(PACKAGES.slice(index + 2)) },
    ),
  ),
  rule(
    'core-below-apps',
    'the engine sits below the apps: no engine package imports the HTTP app, the CLI nor the shell',
    { path: ENGINE },
    { path: [SERVER, CLI, SHELL] },
  ),
  rule(
    'apps-use-the-engine-not-adapters',
    'the HTTP app and the CLI go through the packages over the adapters, and only those call an adapter',
    { path: [SERVER, CLI] },
    { path: ADAPTERS },
  ),
  rule(
    'usage-for-apps-only',
    'usage (the dev instrumentation) is imported by the apps and the shell, never by an engine package: it sits beside the stack, not in it',
    { path: srcOf(PACKAGES) },
    { path: USAGE },
  ),
  rule(
    'usage-imports-only-the-floor',
    'usage imports the adapters and the foundation and nothing above them',
    { path: USAGE },
    { path: srcOf(PACKAGES.slice(2)) },
  ),
  rule(
    'usage-adapters-are-bottom',
    'usage/src/adapters/ is the side-effect folder of usage and imports none of its other files (session.ts imports nothing of this repo at all: the shell preloads it)',
    { path: USAGE_ADAPTERS },
    { path: USAGE, pathNot: USAGE_ADAPTERS },
  ),
  rule(
    'board-is-the-servers',
    'board is the server’s alone: no cli, core or other engine file imports it (the shell reaches it only through the server, which the shell loads)',
    { pathNot: [SERVER, '^packages/server-libs/board/'] },
    { path: '^packages/server-libs/board/' },
  ),
  rule(
    'http-cli-apart',
    'the HTTP app and the CLI are separate apps: neither imports the other',
    { path: SERVER },
    { path: CLI },
  ),
  rule(
    'cli-not-http',
    'the HTTP app and the CLI are separate apps: neither imports the other',
    { path: CLI },
    { path: SERVER },
  ),
  rule(
    'apps-not-the-shell',
    'bin/once-upon.ts in the shell is the one file that knows both apps: neither app, nor core, imports the shell',
    { path: [SERVER, CLI] },
    { path: SHELL },
  ),
  // the tiers inside state and core: each imports only the tiers under it, and the folders of one tier stay apart
  ...Object.entries(TIERS).flatMap(([pkg, tiers]) => [
    ...tiers
      .slice(0, -1)
      .map((name, index) =>
        rule(
          `${pkg}-${name}-below`,
          `a tier imports only the tiers under it: in ${pkg}, ${name} never imports ${tiers.slice(index + 1).join(', ')}`,
          { path: `^packages/server-libs/${pkg}/src/${name}/` },
          { path: `^packages/server-libs/${pkg}/src/(${tiers.slice(index + 1).join('|')})/` },
        ),
      ),
    rule(
      `${pkg}-tier-siblings-apart`,
      `folders in one tier of ${pkg} do not import each other: move what both need down a tier`,
      { path: `^packages/server-libs/${pkg}/src/(${tiers.join('|')})/([^/]+)/` },
      {
        path: `^packages/server-libs/${pkg}/src/$1/`,
        pathNot: `^packages/server-libs/${pkg}/src/$1/$2/`,
      },
    ),
  ]),
  rule(
    'listening-through-service',
    'listening has one way in: the CLI, the HTTP app and the board import features/listeners/service.ts, not the listener files behind it. The queues below it read heartbeats directly',
    {
      path: [
        '^packages/(server/(cli|server)|server-libs/board)/src/',
        '^packages/server-libs/core/src/orchestration/',
      ],
    },
    {
      path: [
        '^packages/server-libs/state/src/records/listeners/',
        '^packages/server-libs/core/src/features/listeners/(?!service\\.ts$)',
      ],
    },
  ),
  rule(
    'runs-through-service',
    'starting, moving and finishing a run has one way in: the CLI, the HTTP app, the board and core/orchestration import features/runs/service.ts, not the files behind it, so no caller builds a registry without the card lookup and skips the ADR-25 checks',
    {
      path: [
        '^packages/(server/(cli|server)|server-libs/board)/src/',
        '^packages/server-libs/core/src/orchestration/',
      ],
    },
    { path: '^packages/server-libs/core/src/features/runs/(?!service\\.ts$)' },
  ),
  rule(
    'only-adapters-run-programs-or-network',
    'only an adapter runs a program or reaches the network (the HTTP app has node:http, to listen). Covers the imports a graph can see; the rest stays ESLint-only (configs/eslint.side-effects.mjs): fs writes (an import of node:fs cannot tell a read from a write), fetch, process.kill and module loaders',
    { path: [NOT_ADAPTERS, SERVER, CLI], pathNot: USAGE_ADAPTERS },
    {
      dependencyTypes: ['core'],
      path: '^(node:)?(child_process|net|https|http2|dgram|tls|dns|worker_threads|vm)(/|$)',
    },
  ),
  rule(
    'only-adapters-run-programs-or-network-http',
    'only the HTTP app (server/, not server/routes/) has node:http, to listen',
    { path: [NOT_ADAPTERS, CLI, ROUTES], pathNot: USAGE_ADAPTERS },
    { dependencyTypes: ['core'], path: '^(node:)?http$' },
  ),
  // the CLI never calls the server (ADR-15). Which imports could make a call are named here; what the graph cannot see (a
  // fetch, a socket, a signal, a program) is packages/server/bridge/test/cli-never-calls-server.test.ts, the real guard
  rule(
    'health-check-is-the-doctors',
    'the doctor’s health check (adapters/bridge-health.ts) is the one call the CLI or the engine makes to the running bridge, and orchestration/bridge/doctor.ts is its one importer: the CLI never calls the server (ADR-15), it reads and writes the shared files through core',
    { pathNot: `${DOCTOR}|${HEALTH_CHECK}` },
    { path: HEALTH_CHECK },
  ),
  rule(
    'gh-reads-are-adapters',
    'every gh call is built in adapters/github/, which also owns GitHub’s paths, queries and field names, and foundation/gh.ts is its one importer (it adds the environment config.json asks for): everything else calls foundation/gh and never assembles gh arguments',
    { pathNot: `${GH_WRAPPER}|${GH_ADAPTER}` },
    { path: GH_ADAPTER },
  ),
  rule(
    'cli-and-core-have-no-route-table',
    'the route table is how a client calls the bridge: the CLI and the engine never import it as a value (a type from it, such as RouteName, is fine). The CLI never calls the server (ADR-15)',
    { path: `${CLI}|${ENGINE}` },
    { path: ROUTE_TABLE, dependencyTypesNot: ['type-only'] },
  ),
  rule(
    'instrumentation-is-for-the-shims',
    'instrumentation (the usage probe) is preloaded by the entry shims (bin/once-upon.mjs, which skills/once-upon/bin/story.mjs runs) and by tests: nothing in src/ imports it (it imports the session adapter, never the other way)',
    { path: [ENGINE, SERVER, CLI] },
    { path: INSTRUMENTATION },
  ),
  // the skill's helper (skills/once-upon/bin) is a shim that runs `once-upon story`: it reaches no package internal. Its one import,
  // the shell's entry, is the single edge the plugin card (bl_mvudmcdy90c99f) replaces
  rule(
    'skills-reach-only-the-cli-entry',
    'a skill reaches no package internal: its helper runs the `once-upon` CLI through the shell entry (packages/server/bridge/bin/once-upon.mjs) and imports nothing else under packages/',
    { path: SKILLS },
    { path: '^packages/', pathNot: ONCE_UPON_ENTRY },
  ),
  rule(
    'bridge-not-the-client',
    'the bridge serves the client packages, it does not import them: the client and the server meet at the contracts package',
    { path: BRIDGE },
    { path: `${PANEL}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${UI_PKG}` },
  ),
  rule(
    'bridge-is-server-only',
    'the bridge is server code: only the server and Node tests import it',
    {
      path: `${WEB}|${EXTENSION}|${PANEL}|${GITHUB_PAGE}|${BRIDGE_CLIENT}|${UI_PKG}|${CONTRACTS}|${TERMS}|${TEST_KIT}`,
    },
    { path: BRIDGE },
  ),
];

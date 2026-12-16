import { PACKAGES } from '../layers.mjs';

export const ENGINE_NAMES = [...PACKAGES, 'usage'];
export const BRIDGE = '^packages/(server|server-libs)/';
export const SHELL = '^packages/server/bridge/';
export const SERVER = '^packages/server/server/src/';
export const CLI = '^packages/server/cli/src/';
export const ROUTES = '^packages/server/server/src/routes/';
export const srcOf = (names) => `^packages/server-libs/(${names.join('|')})/src/`;
// the engine libraries (every engine package, usage included): they sit under the apps
export const ENGINE = srcOf(ENGINE_NAMES);
export const ADAPTERS = srcOf(['adapters']);
export const USAGE = srcOf(['usage']);
export const USAGE_ADAPTERS = '^packages/server-libs/usage/src/adapters/';
// what only an adapter may do: every engine package but adapters, except usage's own adapters folder
export const NOT_ADAPTERS = `${srcOf(ENGINE_NAMES.filter((name) => name !== 'adapters'))}`;
export const HEALTH_CHECK = '^packages/server-libs/adapters/src/bridge-health\\.ts$';
export const GH_ADAPTER = '^packages/server-libs/adapters/src/github/';
export const GH_WRAPPER = '^packages/server-libs/foundation/src/gh\\.ts$';
export const DOCTOR = '^packages/server-libs/core/src/orchestration/bridge/doctor\\.ts$';
// what a client needs to call the bridge: the route table (the routes, and the kit and each area's routes it is built from)
export const ROUTE_TABLE = '^packages/domain/contracts/src/(routes|route-kit|[a-z-]+/routes)\\.ts$';
export const WEB = '^packages/client/web/public/';
export const EXTENSION = '^packages/client/extension/';
export const PANEL = '^packages/client/panel/';
export const GITHUB_PAGE = '^packages/client/github-page/';
export const BRIDGE_CLIENT = '^packages/client-libs/bridge-client/';
export const UI_PKG = '^packages/client-libs/ui-kit/';
export const CONTRACTS = '^packages/domain/contracts/';
export const TERMS = '^packages/domain/terms/';
export const TEST_KIT = '^packages/domain/test-kit/';
export const INSTRUMENTATION = '^packages/server/bridge/instrumentation/';
export const SKILLS = '^skills/';
export const ONCE_UPON_ENTRY = '^packages/server/bridge/bin/once-upon\\.mjs$';

// code that ships to a browser (no Node built-ins)
export const BROWSER = `^packages/(client/(panel|github-page|extension/src)|client-libs/(bridge-client|ui-kit)|domain/(contracts|terms))/|${WEB}`;

export const rule = (name, comment, importer, imported) => ({
  name,
  comment,
  severity: 'error',
  from: importer,
  to: imported,
});

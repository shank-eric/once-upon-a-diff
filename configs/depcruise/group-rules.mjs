import { TEST_KIT, rule } from './shared.mjs';

export const groupRules = [
  // the five folders (configs/layers.mjs GROUPS): domain is the floor, the client and the server never import each other, libs never import apps
  rule(
    'domain-is-the-floor',
    'packages/domain (the terms, the contracts, the test kit) sits under every other group: it imports nothing from them, only its own folder and npm (valibot, linkedom)',
    { path: '^packages/domain/' },
    { path: '^packages/(server|server-libs|client|client-libs)/' },
  ),
  rule(
    'client-side-not-server-side',
    'the client side (client, client-libs) imports nothing of the server side (server, server-libs): they meet at the contracts package, and the bridge serves client files by name (import.meta.resolve), which is not an import',
    { path: '^packages/(client|client-libs)/' },
    { path: '^packages/(server|server-libs)/' },
  ),
  rule(
    'server-side-not-client-side',
    'the server side (server, server-libs) imports nothing of the client side (client, client-libs): it serves their files, it does not import them',
    { path: '^packages/(server|server-libs)/' },
    { path: '^packages/(client|client-libs)/' },
  ),
  rule(
    'libs-not-apps',
    'a libs folder sits under its apps: client-libs imports nothing in client and server-libs nothing in server',
    { path: '^packages/(client|server)-libs/' },
    {
      path: ['^packages/client/', '^packages/server/'],
    },
  ),
  rule(
    'shipped-code-not-the-test-kit',
    'the test kit is dev-only: tests import it, nothing that ships does',
    { path: '^packages/[^/]+/[^/]+/(src|public|bin)/', pathNot: TEST_KIT },
    { path: TEST_KIT },
  ),
  rule(
    'shipped-code-not-test-files',
    "a package's test/ files (its `fixtures` exports) are for tests: nothing that ships imports them, by name or by path",
    { path: '^packages/[^/]+/[^/]+/(src|public|bin)/' },
    { path: '^packages/[^/]+/[^/]+/test/' },
  ),
  rule(
    'test-kit-is-below',
    'the test kit sits below every package: it imports Node and linkedom only',
    { path: TEST_KIT },
    { path: '^packages/', pathNot: TEST_KIT },
  ),
];

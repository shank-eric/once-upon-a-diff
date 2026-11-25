/*
 * ESLint 9 flat config with the base presets (recommended,
 * import, promise, n for Node files, prettier) and typescript-eslint's
 * recommended rules, then this repo's own, stricter rules: braces on every
 * block, descriptive names, no nested ternaries, and full file extensions
 * (Node's type stripping and the bridge's local page resolve no bare paths).
 */
import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import importPlugin from 'eslint-plugin-import';
import nodePlugin from 'eslint-plugin-n';
import promisePlugin from 'eslint-plugin-promise';
import sonarjs from 'eslint-plugin-sonarjs';
import eslintPrettierConfig from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import sideEffects from './configs/eslint.side-effects.mjs';
import { guards } from './configs/eslint.guards.mjs';

const NODE_FILES = [
  'packages/{server,server-libs}/*/**/*.{ts,mjs}',
  'packages/*/*/scripts/**/*.{ts,mjs}',
  'packages/*/*/test/**/*.{ts,mjs}',
  'packages/domain/test-kit/src/**/*.{ts,mjs}',
  'packages/*/*/*.config.{ts,mjs}',
  'skills/**/*.{ts,mjs}',
  '*.config.{ts,mjs}',
];
const LOCAL_PAGE = 'packages/client/web/public/**';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/.output/',
    '**/.wxt/',
    '.yarn/',
    'packages/client/web/public/vendor/',
    'packages/client-libs/ui-kit/vendor/',
  ]),
  eslint.configs.recommended,
  importPlugin.flatConfigs.recommended,
  importPlugin.flatConfigs.typescript,
  tseslint.configs.recommended,
  eslintPrettierConfig,
  {
    plugins: { promise: promisePlugin },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: {
      ...promisePlugin.configs.recommended.rules,
      // rules turned off
      'promise/catch-or-return': 'off',
      'promise/no-nesting': 'off',
      'promise/always-return': 'off',
      'import/no-unresolved': 'off',
      'no-useless-escape': 'off',
      // this repo's rules
      'consistent-return': 'off',
      curly: ['error', 'all'],
      'id-length': [
        'error',
        {
          min: 3,
          properties: 'never',
          exceptions: ['_', '$', 'e', 'i', 'j', 'k', 'id', 'ok', 'fs', 'os', 'el', 'pr'],
        },
      ],
      'import/extensions': ['error', 'always', { ignorePackages: true }],
      'max-len': ['warn', 250],
      'no-nested-ternary': 'error',
      'no-param-reassign': 'off',
      'no-sequences': 'error',
      'no-undef': 'error',
      'no-unused-expressions': 'off',
      '@typescript-eslint/no-unused-expressions': [
        'error',
        { allowShortCircuit: false, allowTernary: false },
      ],
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
      '@typescript-eslint/no-explicit-any': 'error',
      quotes: ['error', 'single', { avoidEscape: true, allowTemplateLiterals: true }],
      radix: ['error', 'as-needed'],
    },
  },
  {
    // TypeScript checks names itself, and knows the types-only globals no-undef doesn't
    files: ['**/*.ts'],
    rules: { 'no-undef': 'off' },
  },
  {
    // the extension: browser and chrome.* globals
    files: ['packages/client/extension/src/**/*.{ts,js}'],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions } },
  },
  {
    files: NODE_FILES,
    ignores: [LOCAL_PAGE],
    plugins: { n: nodePlugin },
    languageOptions: { globals: { ...globals.node } },
    rules: {
      ...nodePlugin.configs['flat/recommended'].rules,
      // rules turned off
      'n/no-extraneous-import': 'off',
      'n/no-missing-import': 'off',
      'n/no-unsupported-features/node-builtins': 'off',
      'n/no-process-exit': 'off',
    },
  },
  {
    // the fake gh the tests point ONCE_UPON_GH at is run as a program, so it keeps its shebang
    files: ['packages/server/bridge/test/fixtures/*.{ts,mjs}'],
    rules: { 'n/hashbang': 'off' },
  },
  {
    // readability measures, warnings only for now (a measuring pass, not a gate yet)
    plugins: { sonarjs, guards },
    rules: {
      'guards/long-guard': ['warn', { max: 4 }],
      'sonarjs/cognitive-complexity': ['warn', 15],
      complexity: ['warn', 10],
      'max-depth': ['warn', 4],
      'no-negated-condition': 'warn',
    },
  },
  {
    // file size: a file past 250 lines is split by what it does (warning only); tests are exempt
    rules: { 'max-lines': ['warn', 250] },
  },
  {
    files: ['**/test/**', '**/*.test.ts'],
    rules: { 'max-lines': 'off' },
  },
  {
    // function size and parameter count, warnings only, src and the board and local page sources (tests, fixtures and stories are long by nature)
    files: [
      'packages/*/*/src/**/*.{ts,js,mjs,tsx}',
      'packages/client/web/public/**/*.{ts,js,mjs,tsx}',
    ],
    rules: {
      'max-lines-per-function': [
        'warn',
        { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      'max-params': ['warn', 4],
    },
  },
  {
    files: ['**/test/**', '**/fixtures/**', '**/*.test.*'],
    rules: { 'max-lines-per-function': 'off', 'max-params': 'off' },
  },
  // side effects (only adapters run programs, write files or reach the network): last, so nothing above loosens them
  ...sideEffects,
);

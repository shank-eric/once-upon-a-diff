/*
 * Which highlight.js language a file is in: by its extension, a few well-known names, or the `#!` line of a script. No DOM here,
 * so node can test it.
 */

const BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  rb: 'ruby',
  rake: 'ruby',
  gemspec: 'ruby',
  ru: 'ruby',
  erb: 'erb',
  yml: 'yaml',
  yaml: 'yaml',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  markdown: 'markdown',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  py: 'python',
  pyi: 'python',
  pyw: 'python',
  sql: 'sql',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'csharp',
  php: 'php',
  pl: 'perl',
  pm: 'perl',
  lua: 'lua',
  r: 'r',
  less: 'less',
  graphql: 'graphql',
  gql: 'graphql',
  diff: 'diff',
  patch: 'diff',
  ini: 'ini',
  toml: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  mk: 'makefile',
  dockerfile: 'dockerfile',
};
const BY_NAME: Record<string, string> = {
  Gemfile: 'ruby',
  Rakefile: 'ruby',
  Guardfile: 'ruby',
  Podfile: 'ruby',
  Brewfile: 'ruby',
  '.bashrc': 'bash',
  '.zshrc': 'bash',
  '.bash_profile': 'bash',
  '.profile': 'bash',
  '.zprofile': 'bash',
  Makefile: 'makefile',
  GNUmakefile: 'makefile',
  Dockerfile: 'dockerfile',
  Containerfile: 'dockerfile',
};

/** A script's interpreter (the shebang's program, after `env` and its flags) as a highlight.js language. */
const BY_INTERPRETER: [RegExp, string][] = [
  [/^python[\d.]*$/, 'python'],
  [/^(ba|z|k|da)?sh$/, 'bash'],
  [/^ruby[\d.]*$/, 'ruby'],
  [/^(node|nodejs|deno|bun)$/, 'javascript'],
  [/^(ts-node|tsx)$/, 'typescript'],
  [/^perl[\d.]*$/, 'perl'],
  [/^php[\d.]*$/, 'php'],
];

/** The language a `#!` line names, or null: `#!/bin/bash`, `#!/usr/bin/env python3`, `#!/usr/bin/env -S node --flag`. */
export function langOfShebang(line: string): string | null {
  const match = /^#!\s*(\S+)(.*)$/.exec(line);
  if (!match) {
    return null;
  }
  let program = match[1].split('/').pop() as string;
  if (program === 'env') {
    program = (
      match[2]
        .trim()
        .split(/\s+/)
        .find((word) => word && !word.startsWith('-')) || ''
    )
      .split('/')
      .pop() as string;
  }
  return BY_INTERPRETER.find(([pattern]) => pattern.test(program))?.[1] ?? null;
}

/**
 * The highlight.js language for a path, by its extension (or a few well-known names), or null. A file with no
 * extension (a script in bin/, say) goes by its `#!` line when `firstLine` has it.
 */
export function langOf(rel: string, firstLine: string | null = null): string | null {
  const name = String(rel).split('/').pop() as string;
  if (BY_NAME[name]) {
    return BY_NAME[name];
  }
  const dot = name.lastIndexOf('.');
  if (dot > 0) {
    return BY_EXT[name.slice(dot + 1).toLowerCase()] || null;
  }
  return firstLine ? langOfShebang(firstLine) : null;
}

#!/usr/bin/env node
// This repo's own `screens` recipe (the RepoSettings `screens` entry for once-upon-a-diff): `once-upon story shoot` runs this as
// the recipe's `start`. It serves a throwaway bridge on 127.0.0.1 with one fixture local story, in a temp ONCE_UPON_HOME and a temp
// git repo: never the real home, never port 4823. The story's page is http://127.0.0.1:PORT/local/screens-fixture/ (the page
// needs no token). It runs until SIGTERM/SIGINT, then closes the bridge and removes its temp folders.
//
// Usage: node scripts/screens-app.mjs [--port N]      (default 4917; 0 picks a free port, the URL line says which)
// Recipe: {"start": "node scripts/screens-app.mjs", "ready": "http://127.0.0.1:4917/local/screens-fixture/"}
// The shot URL is the printed line (it ends in #key=...): the key is `viewKey(FIXTURE_TOKEN, 'screens-fixture')`.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const STORY_ID = 'screens-fixture';
const DEFAULT_PORT = 4917;
const LIVE_PORT = 4823;
// not a secret: the token of a throwaway bridge that only this script's own temp home and loopback port know
const FIXTURE_TOKEN = 'screens-app-fixture-token';

const portAt = process.argv.indexOf('--port');
const port = portAt >= 0 ? Number(process.argv[portAt + 1]) : DEFAULT_PORT;
if (!Number.isInteger(port) || port < 0 || port === LIVE_PORT) {
  process.stderr.write(`screens-app: --port must be a number other than ${LIVE_PORT}\n`);
  process.exit(2);
}

const root = mkdtempSync(path.join(os.tmpdir(), 'once-upon-screens-app-'));
let server = null;
let stopping = false;
function stop(code = 0) {
  if (stopping) {
    return;
  }
  stopping = true;
  const finish = () => {
    rmSync(root, { recursive: true, force: true });
    process.exit(code);
  };
  if (!server?.listening) {
    finish();
    return;
  }
  server.closeAllConnections?.();
  server.close(finish);
}
process.on('SIGTERM', () => stop());
process.on('SIGINT', () => stop());
process.on('uncaughtException', (error) => {
  process.stderr.write(`screens-app: ${error?.message ?? error}\n`);
  stop(1);
});
// the shoot kills this process from its own exit handlers; if it dies hard, this is what ends the bridge
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) {
    stop();
  }
}, 500).unref();
const home = path.join(root, 'home');
const repo = path.join(root, 'repo');
// nothing below may reach the real home, even by a module that reads the variable
process.env.ONCE_UPON_HOME = home;
mkdirSync(home);
mkdirSync(repo);

const git = (...args) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Screens',
      GIT_AUTHOR_EMAIL: 'screens@example.com',
      GIT_COMMITTER_NAME: 'Screens',
      GIT_COMMITTER_EMAIL: 'screens@example.com',
    },
  }).trim();

git('init', '-q', '-b', 'feature');
writeFileSync(path.join(repo, 'greeting.txt'), 'hello\nworld\n');
git('add', '.');
git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');
writeFileSync(path.join(repo, 'greeting.txt'), 'hello\nbrave new world\n');
git('commit', '-q', '-am', 'change the greeting');

const chapters = path.join(root, 'chapters.json');
writeFileSync(
  chapters,
  JSON.stringify({
    title: 'A fixture story',
    chapters: [{ title: 'Chapter 1: The greeting', refs: [], files: ['greeting.txt'] }],
  }),
);

const { viewKey } = await import('@once-upon-a-diff/state/records/page-links/page-key');
const { createLocalStory } = await import('@once-upon-a-diff/stories/local-story');
const { createBridge } = await import('@once-upon-a-diff/server/index');
createLocalStory({ home, repo, base, head: 'HEAD', chapters, id: STORY_ID });

server = createBridge({
  home,
  token: FIXTURE_TOKEN,
  log: () => undefined,
  checkPr: async () => ({ merged: false, why: null }),
  checkBranch: async () => null,
  checkRequested: async () => [],
  checkMerged: async () => null,
  keeper: false,
});
server.on('error', (error) => {
  process.stderr.write(`screens-app: ${error.message}\n`);
  stop(1);
});

server.listen(port, '127.0.0.1', () => {
  const { port: bound } = server.address();
  process.stdout.write(
    `screens-app: http://127.0.0.1:${bound}/local/${STORY_ID}/#key=${viewKey(FIXTURE_TOKEN, STORY_ID)}\n`,
  );
});

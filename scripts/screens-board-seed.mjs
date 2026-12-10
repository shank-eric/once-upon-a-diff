// The seed for scripts/screens-app.mjs's /board page: the same files the real board reads (backlog.jsonl events written as
// the CLI writes them, agent runs through AgentRegistry), so a board shot shows real cards in real columns. One card per spot a
// board chapter may need: open, a working author, a finished author with a commit (the checks column), on hold with its reason, someday,
// landed. Neutral names, repo acme/widgets (never a real checkout), times relative to now (the board shows ages).
// Limit: at the shoot's 1280 width the columns end at "Ready for your review" and the later ones sit in an inner scroller, so
// the landed (Done) card is seeded for the board's data but cannot be shot; a chapter about the Done column has no honest shot.
// Nothing here reaches outside the temp home: a fake it2 (so the real iTerm is never asked) and one status file (so the board
// does not show its "no status hook" setup warning across every shot).
// A test (screens-app.test.ts) pins the columns these land in, so a schema change breaks it and not a story's shots.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const REPO = 'acme/widgets';

/** The seeded cards: id, title, and the column each one should land in (the test reads this list). */
export const SEEDED_CARDS = [
  { id: 'bl_screens01', title: 'Open: add a search box to the widget list' },
  { id: 'bl_screens02', title: 'Working: retire the old widget importer' },
  { id: 'bl_screens03', title: 'Checks: cache the widget thumbnails' },
  { id: 'bl_screens04', title: 'On hold: rename the widget settings page' },
  { id: 'bl_screens05', title: 'Someday: a dark theme for widgets' },
  { id: 'bl_screens06', title: 'Landed: fix the widget count' },
];

/** Writes backlog.jsonl and the agent runs into `home`, and a config.json that points the board at an empty sessions folder and a fake it2, and leaves worktrees off. */
export async function seedBoard(home, sessionsDir) {
  const { AgentRegistry } = await import('@once-upon-a-diff/state/records/agents/registry/index');
  const now = Date.now();
  const ago = (minutes) => new Date(now - minutes * 60000);
  const stamp = (minutes) => ago(minutes).toISOString();
  const [open, working, ready, held, someday, landed] = SEEDED_CARDS;
  const add = (card, minutes, branch = null) => ({
    op: 'add',
    id: card.id,
    title: card.title,
    note: null,
    repo: REPO,
    branch,
    by: 'cli',
    at: stamp(minutes),
  });
  const start = (card, branch, minutes, agent) => ({
    op: 'start',
    id: card.id,
    branch,
    repo: REPO,
    by: agent,
    at: stamp(minutes),
  });
  const events = [
    add(open, 300),
    add(working, 240),
    start(working, 'retire-importer', 200, 'author-importer'),
    add(ready, 180),
    start(ready, 'cache-thumbnails', 150, 'author-thumbnails'),
    add(held, 160),
    {
      op: 'hold',
      id: held.id,
      on: true,
      reason: 'waiting on the design review',
      by: 'cli',
      at: stamp(60),
    },
    add(someday, 120),
    { op: 'someday', id: someday.id, on: true, by: 'cli', at: stamp(100) },
    add(landed, 90),
    start(landed, 'fix-count', 80, 'author-count'),
    { op: 'done', id: landed.id, sha: 'c'.repeat(40), by: 'cli', at: stamp(10) },
  ];
  writeFileSync(
    path.join(home, 'backlog.jsonl'),
    events.map((event) => JSON.stringify(event)).join('\n') + '\n',
  );
  // worktrees off: the scan takes seconds to finish and a shot would catch "scanning", and no real checkout is read
  // the board looks for the it2 CLI (the setting's path first, then the real iTerm's): a script that lists no tabs keeps it off the real one
  const it2 = path.join(home, 'it2');
  writeFileSync(it2, '#!/bin/sh\nexit 0\n');
  chmodSync(it2, 0o755);
  writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      board_sessions_dir: sessionsDir,
      board_it2_path: it2,
      board_worktrees: false,
    }),
  );
  // one fresh status file, as the hook writes it: the board takes its absence for "the hook is not installed" and shows a warning
  // (the file is for no live session, so it changes no card; the sweep removes only day-old files)
  mkdirSync(path.join(home, 'status'));
  writeFileSync(
    path.join(home, 'status', 'screens-seed.json'),
    JSON.stringify({
      session_id: 'screens-seed',
      at: now,
      state: 'working',
      detail: null,
      event: 'UserPromptSubmit',
    }),
  );

  const runs = new AgentRegistry(home);
  const run = (name, sid, card, branch, task) =>
    runs.start({
      name,
      sid,
      kind: 'author',
      task,
      card: card.id,
      repo: REPO,
      branch,
      model: 'sonnet',
      effort: 'high',
      at: ago(45),
    });
  run('author-importer', 'a1b2c3d4', working, 'retire-importer', 'retire the old importer');
  runs.beat('author-importer', {
    n: 3,
    of: 6,
    step: 'code',
    note: 'removing the importer',
    at: ago(2),
  });
  run('author-thumbnails', 'b2c3d4e5', ready, 'cache-thumbnails', 'cache the thumbnails');
  runs.finish('author-thumbnails', {
    outcome: 'thumbnails cached',
    result: { commit: 'd'.repeat(40), branch: 'cache-thumbnails' },
    at: ago(20),
  });
  run('author-count', 'c3d4e5f6', landed, 'fix-count', 'fix the count');
  runs.finish('author-count', {
    outcome: 'count fixed',
    result: { commit: 'c'.repeat(40), branch: 'fix-count' },
    at: ago(15),
  });
}

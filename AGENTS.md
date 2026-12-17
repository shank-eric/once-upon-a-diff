# Agent rules for this repo

Standing rules for any agent working in Once Upon a Diff. A brief only needs to add the task.

## Git

- Never push. Never open a PR.
- One commit per branch. Squash your own work before handing back.
- Worktrees go in `../once-upon-a-diff-worktrees/<name>`, next to the main checkout, never inside it.
- Never delete branches or worktrees.
- Never `git stash`: the stash is shared by every worktree.
- An agent's notes file goes next to its worktree as `<branch>.notes.md`. Scratch text (a card note drafted before `backlog add`, logs) goes in the agent's scratchpad, never loose in the worktrees folder.

## Backlog cards

How cards, runs, the sweep and landing work is in [ADR-25](docs/adr/adr-25-the-card-owns-its-runs.md) and [ADR-29](docs/adr/adr-29-one-stored-card-record.md) (their "Operating rules" sections); `once-upon card status ID` says where a card stands. What you decide:

- You are on a card by being dispatched (`once-upon dispatch`, which prints your brief) or, for a parent session that codes itself, by `once-upon agent start --self --card <id>`. There is no claim step. `<your name>` is the name in your ledger line and beat lines.
- End with `once-upon handback <name>`. Finish a run with `--commit <sha> --card <id>` so a deploy can land the card; a fix round is a fresh `fixer` run on the same card (`fix-<branch>`).
- A card always carries its branch. After a rename or switch, run `once-upon backlog branch <id> <new-branch>`.
- A run names its card with `--card`. A critic, fixer or storyteller must, and a critic finishes with `--findings N` (0 if none). One open author per card.
- A subagent never uses `--self`; a parent session never invents a run name.

## The live bridge

- Never restart the live bridge (port 4823) and never reload the extension.
- Deploys happen only through `scripts/deploy-local.sh`, run by the main session. The default is `--batch <base> <sha>...`, which cherry-picks and runs the gates (the full suite, typecheck and lint authors leave to it) in the one `deploy` worktree; `--yes <branch-or-sha>` is a fast-forward with no gates, only on the user's say-so.

## Tests and checks

- Run quiet. Targeted first (`node --test test/<file>.test.ts` from the package that holds the test: an engine package (`adapters`, `foundation`, `stories`, `usage`, `state`, `core` or `board`), `cli` or `server` for the pure ones, `packages/server/bridge` for the ones that start a bridge or run the CLI (`startBridge`, `runCli` and the fixtures live there). The tests for a changed `packages/<group>/<pkg>/src/<x>.ts` are the package's `test/<x>*.test.ts` and any test file that imports the changed module (`grep -l` in `test/`); a changed test file runs itself. The full suite runs at the deploy gate, not at author hand-back. Print failures only.
- Run scratch probes under a hard timeout (`timeout -s KILL 60 ...`) and check `ps` for leftovers before handing back.
- Client test runs and scratch probes use `timeout -s KILL 60 node --max-old-space-size=1024 --test ...` (a busy loop ignores SIGTERM). A test never `assert.equal`/`deepEqual`s a DOM element: use `assert.ok(el)` / `assert.ok(!el)`.
- A new test that starts a bridge (`startBridge`) or spawns the CLI (`runCli`) needs a reason in its header comment (a route's wiring, a real process, the poll): a CLI verb is tested by `runCommand` (`runVerb` in `packages/server/cli/test/helpers.ts`, a temp home, no spawn), a route handler in `packages/server/server/test`, a pure rule in the package that owns it.
- A test waits for what it needs (`waitFor`, `waitForLine`, `fakeClock` from the test-kit's `wait`) and never sleeps a fixed time: `test-timing-scan.test.ts` fails a new test file that sleeps or reads the real home (`configs/test-timing.allow.json` lists the older ones and only shrinks).
- One heavy test run at a time. Check the load before starting a second one. Heavy (through `once-upon heavy`): the full `yarn test`, the whole-repo `yarn typecheck` and `yarn lint`, a whole bridge test run (`yarn workspace once-upon-a-diff test`, 100+ files), `yarn test:extension`, `yarn test:expand` and the pixel shots. Not heavy, run bare: targeted test files, `yarn format:check`, `yarn depcruise` (about 2 s), `yarn eslint --cache <changed files>`, `yarn workspace <pkg> typecheck` for a changed workspace and a whole workspace's test other than the bridge's.
- Before handing back (the author gate): the targeted tests for the files you changed, `yarn eslint --cache` on the changed files, `yarn format:check` and `yarn workspace <pkg> typecheck` for each changed workspace. The full `yarn test`, the whole-repo `yarn typecheck` and `yarn lint` run only when the diff (`git diff --name-only <base>...HEAD`) touches `packages/domain/`, `packages/server-libs/foundation/`, `configs/` or a `tsconfig*.json` at the repo root; otherwise the deploy gate (`scripts/deploy-local.sh --batch`, run by the editor session) runs them. A Success check in your brief that names a command wins.
- Warn-only advice, after your one commit: `git diff -U0 <base>...HEAD | yarn dup:rules` (a condition you wrote out is an exported predicate's body: call the predicate, or say why not in your report), `yarn dup` (copy-paste clones), `yarn dup:functions` (same function under other names). The story-quality check and each tool's details are in [docs/checks.md](docs/checks.md).
- A change that should alter the board rewrites its goldens with `UPDATE_SNAPSHOTS=1 node --test test/board-snapshot.test.ts` (from `packages/server/bridge`): review the diff. After changing the story rules in `skills/once-upon/SKILL.md`, re-tell the recorded story fixtures by hand with `yarn eval:stories` (calls a model, costs money, never run by `yarn test`).

## Browsers

- `yarn test:extension` only when the diff touches `packages/client/` or `packages/client-libs/`. It runs headless in a throwaway profile against its own bridge and a fake `gh`, never port 4823 or your GitHub login, but it reads public github.com, so it needs the network. Treat it as heavy (one at a time), through `once-upon heavy <name> yarn test:extension` (from a shell not on Node 24: `ONCE_UPON_PATH="$PATH" fnm exec --using=24 once-upon heavy ...`). Its pixel checks compare 14 screenshots strictly; a change that should alter the look rewrites the baselines with `UPDATE_SNAPSHOTS=1 yarn test:extension`: review the PNG diff. Details are in [docs/checks.md](docs/checks.md).
- `once-upon story shoot` (a storyteller's screenshots for a local story, SKILL.md step 3e; also an author's "look at the page" shot of a visual change) is a browser run too but takes the browser lane of the heavy lock itself: never wrap it in `once-upon heavy`. Its recipe for this repo is `scripts/screens-app.mjs` (a fixture story page and a seeded `/board/`; `--urls` prints their URLs). Details are in [docs/checks.md](docs/checks.md).
- Look at the page: when your change touches anything rendered (HTML, CSS, client JS, a page or component), render it and look before you hand back. Serve or open the page, take a headless screenshot at a desktop size (about 1280x800) through the repo's screenshot command (in once-upon repos `once-upon story shoot`, which takes the browser lane itself: never wrap it in `once-upon heavy`; otherwise `once-upon heavy --lane browser <name> <command>`), Read the PNG as an image, fix what looks wrong (clipping, overlap, empty bands, unreadable text), and list the PNG paths in your hand-back outcome or notes file. Tests alone never count as done for a visual change.
- Claude in Chrome may be used to look at the board or a page, as long as Eric keeps control of his browser: open your own new tab and work only there, never touch his tabs, never resize or focus windows, never trigger dialogs, and close your tab when done.

## Structure

- `configs/.dependency-cruiser.mjs` is the one home for which package, layer or region may import which, and for import cycles (`yarn depcruise`, run by `yarn lint`). Do not work around it: if a layer really has to move, change its rules there. ESLint (`eslint.config.mjs`) keeps style and `eslint.side-effects.mjs`.
- `packages/` is five folders (`server`, `server-libs`, `client`, `client-libs`, `domain`; `configs/layers.mjs` `GROUPS` is the one list, ADR-28). Server side never imports client side or the other way, a libs folder never imports its apps, and `domain` imports nothing above it. The engine's layers, the client packages and the test-kit are mapped in [docs/structure.md](docs/structure.md); `package-layout.test.ts` pins the folders.
- Only an adapter runs a program, writes a file or reaches the network: add a function to `packages/server-libs/adapters/src/` (`os.ts`, `git/`, `stores/fs/files.ts`...) instead of calling `child_process`, `node:fs` writes or `fetch` from another package, a route or a command.
- The CLI never calls the server (ADR-15): it reads and writes the shared files through core (`once-upon doctor`'s health check is the one exception). The formats of `agents.jsonl`, `backlog.jsonl`, `inbox.jsonl`, `builds.json` and `fixes.json` are in `packages/domain/contracts/src/files/schemas.ts`, and nowhere else.
- No path climbs out of one package into another: reach it by name (an `exports` entry plus a normal import, or `import.meta.resolve('@once-upon-a-diff/<pkg>/<path>')`). A package.json script calls another package's script through `yarn workspace @once-upon-a-diff/<pkg> <script>`; a tsconfig keeps its `paths` in the root `configs/tsconfig.assets.json` and names a package's global types in `types`. `packages/server/bridge/test/no-cross-package-paths.test.ts` scans `packages/` and `scripts/` for a `../` path into another package; a path that cannot be a name goes in `configs/cross-package-paths.allow.json` with its reason.
- A test of client code lives in the client package that owns it. A skill carries no code of its own (it runs `once-upon story <verb>`).
- Prefer codemods for moves and renames: `git mv` plus ts-morph or sed, then check the diff is only the move.

## Readability

- Name a long or negated guard as a predicate (`isStale(card)`, not `!a || (b && !c) || d || e`). `guards/long-guard` (over four terms), `complexity`, `sonarjs/cognitive-complexity` and `max-depth` (`eslint.config.mjs`) measure the length and nesting; `no-negated-condition` catches only a negated test that has an `else` or is a ternary.
- `complexity`, `sonarjs/cognitive-complexity`, `max-depth`, `guards/long-guard`, `max-lines-per-function` and `no-negated-condition` are `error`: `yarn lint` fails on one. `max-lines`, `max-params` and `guards/long-comment` stay `warn`, and a ratchet holds them: `yarn lint` and the deploy gate fail when a file has more warnings of one of them than `configs/lint-ratchet.allow.json` allows (a file not listed allows zero, so new code is clean). The file only shrinks: fix warnings, then run `yarn lint:ratchet --update` and commit the lowered file (it refuses a raise; a rename keeps its counts). A new `eslint-disable` of any of the nine rules fails too. Before handing back, `yarn lint:ratchet <changed files>` ([docs/checks.md](docs/checks.md)).
- `guards/long-comment` (warn, `src` and the board's `public` only) flags a comment over 3 lines, a block or a run of own-line comments on consecutive lines counted together: write one short line for what the code cannot show, and put history and reasons in the commit message.
- `max-lines-per-function` (80, blanks and comments skipped, an error) and `max-params` (4, a warning) apply in `src` only (tests and fixtures are off): split a long function by naming its steps, and pass an options object past four parameters.
- Ask the rule that already exists; do not restate it. Call the function that owns a condition (a stage, a status, a term in `terms`) instead of rewriting its test inline.
- Return early, one reason per guard, and put the reason in the guard's name or a short comment. No `else` after a `return` (advice only, no rule checks it).
- Keep nesting to four levels (`max-depth`): past that, pull the inner block into a named function.

## Secrets

- Never print `~/.once-upon/token` or `once-upon token` output into chat, a report, a note or a test's output: sessions are copied to OneDrive and the token stays valid until rotated. Never `cat ~/.once-upon/config.json` either (it holds no token now, but may hold other settings): read one setting with `once-upon config get <key>` or `jq -r '.<key>' ~/.once-upon/config.json`.
- A story link handed to the user comes from `once-upon page --story ID --no-open --with-key` (the full URL with its `#key`): it may go in chat and in reports, because a keyless link does not open for the user. `once-upon token` and `once-upon setup` print the token only on a terminal.
- Tests use a temp home (`ONCE_UPON_HOME`) and never touch `~/.once-upon`. `packages/server/bridge/test/no-secret-prints.test.ts` fails on an instruction that prints the token file, a whole config.json, or a real-looking page key.

## Agent setup

- `once-upon beat` posts a progress beat, `once-upon heavy` is the machine-wide heavy-run lock (`--lane browser` is a second lock for a single-spec browser run; `once-upon deploy NAME COMMAND...` is run by the editor itself, never through an agent), and `skills/once-upon-editor/` runs a repo's build queue, launching each agent with `once-upon dispatch`. Per-user editor profiles live in `~/.once-upon/editor/`, never in the repo. Agent definitions live in `agents/`; the README's "Running a build queue" has the details.

## Reporting

- Post progress beats with `once-upon beat <name> <N>/<M> <step> "<few words>"` (from a shell not on Node 24: `fnm exec --using=24 once-upon beat ...`; a failing beat means Node 24 was not found, so tell the launching session).
- Ledger lines are the main session's job. Do not write to the ledger.
- Pass long text to once-upon with `--<flag>-file PATH` or `--<flag> -` (stdin), never as one long argument: a watchdog on this Mac kills node when a single argument passes about 1,000 bytes.
- Keep the final report short: what changed, the checks you ran, anything left open.

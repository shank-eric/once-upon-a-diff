# Shot engines

`once-upon story shoot` takes a story's screenshots with the engine the repo's `screens` recipe names (`repos.<name>.screens` in `~/.once-upon/config.json`). Everything after the shot is the same for both: the verb checks the PNG (at most 1280 wide, 4000 tall, 1.5 MB), refuses an error page, copies it into the story's `shots/` and `chapters.json`, and lists what it could not shoot in `<D>/screens-gaps.md` (the verb still exits 0). It runs in the heavy lock's browser lane; never wrap it in `once-upon heavy`.

## `playwright` (the default)

For a repo with no browser-test stack. The recipe is `start` (serves the app), `ready` (a URL that answers once it is up; relative screen URLs are read against it), and optionally `setup`, `env_file` and `source`. A fresh Playwright page loads each screen, with no login, cookies or stored state: a screen that needs a signed-in user is a gap.

## `cypress`

For a repo that already has Cypress (its own login command, its own config). The repo's spec takes the shots; once-upon ships none.

```json
{ "repos": { "acme/widgets": { "screens": {
  "engine": "cypress",
  "command": "cd apps/web/cypress && npx cypress run --headless --browser chrome --config-file config/qa.config.js --spec e2e/once-upon-shots.cy.ts --config retries=0,screenshotsFolder=$ONCE_UPON_SHOTS_DIR",
  "timeout": 600,
  "source": "local-stack"
} } } }
```

- `command` (required): the whole command, a shell line run once in the repo, in a process group of its own. `timeout` is its limit in seconds (default 600, at most 900); past it the group is killed and shots it already left are still taken.
- `start`, `ready`, `setup`, `env_file` are optional. With `start`, the app is served first and `ready` is polled, as for Playwright. With only `ready`, it is just the base for relative screen URLs (an env that is already served is never refused as "something already answers"). With neither, the spec's own `baseUrl` decides. `env_file` lines go into the command's environment.
- The run happens once for the whole story, before any shot is taken, with every screen of every chapter that needs shooting (at most 3 a chapter). The story's 12-shot limit is applied afterwards, so a screen it drops was shot for nothing.
- The command is run from a shell that has what the repo's login needs (AWS credentials, QA accounts, env vars): once-upon passes its own environment on. A repo's config that wraps Cypress in a paid visual service should use another config for this run.

### What the spec gets

| Variable | Value |
| --- | --- |
| `ONCE_UPON_SHOTS_INPUT` | a JSON file: `{ "viewport": { "width": 1280, "height": 800 }, "maxHeight": 4000, "screens": [{ "key": "<chapter>/<id>", "name": "<file stem>", "url": "<absolute when ready is set>", "full": false }] }` |
| `ONCE_UPON_SHOTS_DIR` | the folder to leave PNGs in (Cypress's `screenshotsFolder`) |
| `ONCE_UPON_SHOTS_BASE_URL` | the recipe's `ready`, when set |

Each is also set with a `CYPRESS_` prefix, because that is the only form Cypress hands to a spec (`Cypress.env('ONCE_UPON_SHOTS_INPUT')`).

The spec reads the input, and for each screen signs in as the repo's own login does, visits `url`, and calls `cy.screenshot(name, { capture: full ? 'fullPage' : 'viewport' })`. Rules the engine relies on:

- **The file stem is `name`.** `cy.screenshot(name)` writes `<DIR>/<spec path>/<name>.png`; the engine finds it at any depth by that exact stem. `name (failed).png` and `name (attempt 2).png` never match, so a failed screenshot is never taken as the shot. Pass `retries=0` for the run (`--config retries=0,screenshotsFolder=...`, one comma-joined `--config`), so a failed first attempt cannot leave a stale `name.png`.
- **1280 wide, scale 1.** Call `cy.viewport(input.viewport.width, input.viewport.height)`: the repo's own viewport default (1440 or a retina capture) makes a PNG wider than 1280, which the verb refuses with a gap line.
- **Height.** `fullPage` is not capped by Cypress. A page taller than `maxHeight` is refused by the verb: use `clip` or the viewport for a tall page.
- **An error page.** Optionally write `<DIR>/<name>.json` beside the PNG, `{ "status"?: number, "alerts"?: string }`. It feeds the same check Playwright's scan does (an error status, or alert text that says it failed). Without it the shot has status 200 and no alerts.
- **Headless only.** `cypress open` takes no screenshots; use `cypress run`.
- **No secrets in logs.** The command's output goes to `<D>/screens-engine.log` (overwritten each run, never printed). A gap line quotes only its last three lines (300 characters), but the log is yours to keep clean: a login command that logs a password leaves it there.

### How failures read in `screens-gaps.md`

- The command could not start or the app never came up: `<chapter>/<id>: could not start the app or browser (<why>)` for every planned screen.
- The command ended and made no PNG for a screen: `<chapter>/<id>: the cypress run exited <code> and made no shot for it (…; log: <path>; last lines: …)`. Shots it did make are still taken, so a partly passing run is useful.
- The command passed its limit: `the cypress run passed its <n> s limit and made no shot for it`.
- A PNG that is too wide, too tall or too big: the verb's own message for it.

### Never production

Point the spec at a dev, QA or local app, never at production or a real customer's data: once-upon does not check the URLs.

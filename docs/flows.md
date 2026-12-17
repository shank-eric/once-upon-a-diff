# Once Upon a Diff: request flows

Five requests, followed from the click or the command to the file written and back, as the code stands on main at 168b6b1 (11/5, after the package split). Each hop names its layer, the file it happens in and a name to find in that file, so a reader can open the file and search for the name. `packages/server/bridge/test/doc-refs.test.ts` checks that every cited file exists and holds its name, so a rename fails the suite until the doc follows; a line that moves breaks nothing. [`state-map.md`](state-map.md) says what each file holds, ADR-15 says why the client layers are what they are, and ADR-20 and ADR-21 say the same for the bridge's packages and tiers.

1. [Build a story](#1-build-a-story)
2. [Ask](#2-ask)
3. [Board refresh](#3-board-refresh)
4. [Start listening](#4-start-listening)
5. [An agent's run, through to its card landing](#5-an-agents-run-through-to-its-card-landing)

## Reading the tables

Paths are from the repo root. After each file comes, in parentheses, the name to search for in it.

| Layer | What it is |
|---|---|
| `app` | knows its host: the client apps (the extension's content scripts and service worker, the board and local pages in `packages/client/web`) and the server apps (`packages/server/server` and `packages/server/cli`, started by the shell in `packages/server/bridge/bin`) |
| `library` | the client libraries in ADR-15's diagram, which an app imports: `packages/client/panel` (which an app hands its host through `PanelHost`), `packages/client-libs/bridge-client` (the typed client and the poll), `packages/client-libs/ui-kit` and `packages/client/github-page` (the diff-page reader, drawn beside them) |
| `contracts` | `packages/domain/contracts`: the route table, the wire types and the schemas, over `packages/domain/terms`, the pure rules that import nothing (the diagram's floor) |
| `service` | the engine over the adapters, the diagram's one box, in packages (ADR-24, bottom to top): `foundation`, `stories`, `state` (`records/`, `queues/`), `core` (`features/`, `orchestration/`) and `board`, with `usage` beside them: the rules. No side effects of their own |
| `adapter` | `packages/server-libs/adapters/src/`, the bottom of that box: every file write, program run and network call. The files they write under `~/.once-upon` are where the server and the CLI meet |
| `outside` | not this repo's code: a Claude Code session, a skill, an agent's own `once-upon beat` call, `it2` |

Two things every HTTP hop shares, written once here:

- **Getting to the bridge.** The extension's content scripts never call the bridge. `callBridge` sends the service worker a message (`packages/client/extension/src/content/bridge.ts` (`chrome.runtime.sendMessage`)), the worker checks the route is one the extension may call (`packages/client/extension/src/bridge-call.ts` (`matchRoute`)) and fetches `127.0.0.1` with the token (`packages/client/extension/src/bridge-call.ts` (`createBridgeCaller`)), after the listener there proves it knows the token, on every call (`POST /auth/handshake`, `packages/server/server/src/session-routes.ts` (`handshake`)). A page fetches with its own key instead: the board's transport is at `packages/client/web/public/board.ts` (`transport`).
- **Inside the bridge.** One handler (`packages/server/server/src/index.ts` (`http.createServer`)) checks Host and Origin, serves pages, then checks the key (`packages/server/server/src/api-call.ts` (`checkApiCall`)). A bridge-wide route is found in `API_ROUTES` and run (`packages/server/server/src/api-call.ts` (`route.handle(call)`)). A story route goes through `storyCall` (`packages/server/server/src/api-call.ts` (`storyCall`)), which finds the story and runs its route (`packages/server/server/src/api-call.ts` (`route.handle(call, story)`)). Every handler that takes a body checks it with `parseBody` against the contracts package's schema before it acts.

## 1. Build a story

A reviewer clicks **Build story** on a PR's tag. The bridge only queues the request. A listening Claude session takes it, writes the story with the once-upon skill and publishes it, and the tag sees it ready.

```mermaid
flowchart LR
  tag["PR tag<br/>(extension)"] -->|POST /api/builds| route["routes/builds.ts"]
  route --> svc["Builds.request"]
  svc --> q["RequestQueue.update"]
  q --> lock["updateJson + lock"]
  lock --> file[("builds.json")]
  wait["once-upon wait"] --> take["Builds.toHand<br/>(claims under the lock)"]
  take --> file
  wait -->|prints, exits| session["Claude session<br/>once-upon skill"]
  session --> pub["once-upon publish"]
  pub --> settle["Builds.settle"]
  settle --> file
  tag -.->|polls status-many| file
```

**Ask for it**

| # | Layer | Hop | At |
|---|---|---|---|
| 1 | `app` | the tag's Build story click calls the typed client | `packages/client/extension/src/content/pr-tags.ts` (`ROUTES.buildRequest`) |
| 2 | `contracts` | the route: `POST /api/builds`, token only | `packages/domain/contracts/src/bridge/routes.ts` (`buildRequest`) |
| 3 | `app` | through the service worker to the bridge, as above | `packages/client/extension/src/entrypoints/background.ts` (`callBridge`) |
| 4 | `app` | the route checks the body and asks for the build | `packages/server/server/src/routes/builds.ts` (`parseBody`) |
| 5 | `service` | `Builds.request` checks the repo and number | `packages/server-libs/state/src/queues/requests/builds/index.ts` (`Builds`) |
| 6 | `service` | and changes `builds.json` in one locked step | `packages/server-libs/state/src/queues/requests/builds/index.ts` (`this.queue.update(`) |
| 7 | `service` | `RequestQueue.update` | `packages/server-libs/state/src/queues/requests/queue.ts` (`update<T>(`) |
| 8 | `adapter` | reads, changes and writes the file under its lock folder | `packages/server-libs/adapters/src/stores/fs/lock.ts` (`updateJson`) |
| 9 | `adapter` | the lock: the folder `builds.json.lock`, taken over once it is 30 s old (a holder stalled past 30 s can lose it; a wait past 35 s throws) | `packages/server-libs/adapters/src/stores/fs/lock.ts` (`withLock`) |
| 10 | `adapter` | **writes `builds.json`** through a temp file and a rename | `packages/server-libs/adapters/src/stores/fs/json-file.ts` (`writeJsonAtomic`) |
| 11 | `app` | back: the route answers the request's state, and the tag shows Queued | `packages/server/server/src/routes/builds.ts` (`requestBuild`) |

**A listening session takes it**

| # | Layer | Hop | At |
|---|---|---|---|
| 12 | `app` | `once-upon wait --repo` (started by the once-upon-listen skill) enters the CLI | `packages/server/bridge/bin/once-upon.ts` (`main`) |
| 13 | `app` | the command table runs `wait` | `packages/server/cli/src/index.ts` (`entry.run(`) |
| 14 | `service` | each loop asks for build requests to hand over | `packages/server-libs/core/src/features/listeners/wait/wait-hand.ts` (`builds.toHand(`) |
| 15 | `service` | `Builds.toHand` picks this wait's requests | `packages/server-libs/state/src/queues/requests/builds/store.ts` (`toHand`) |
| 16 | `service` | and claims them in the same locked write, so no other wait gets them | `packages/server-libs/state/src/queues/requests/queue.ts` (`take`) |
| 17 | `app` | the wait returns the request, the CLI prints it and exits, which wakes the session | `packages/server/cli/src/commands/inbox.ts` (`outcome`) |
| 18 | `service` | with nothing to hand, it sleeps until the inbox file changes or 2 s pass | `packages/server-libs/core/src/features/listeners/wait/poll.ts` (`watch`) |

**The story is written and published**

| # | Layer | Hop | At |
|---|---|---|---|
| 19 | `outside` | the once-upon skill gathers the PR with `gh`, writes the chapters and runs `story.mjs build` (`once-upon story build`), which checks them and publishes them itself | `packages/server/cli/src/commands/story-verbs.ts` (`publishStory`) |
| 20 | `app` | `publish`, run in process by `once-upon story build` | `packages/server/cli/src/commands/stories.ts` (`publish`) |
| 21 | `service` | places the story's folder: `.once-upon/<id>/` in the repo's checkout when the bridge knows it, else `~/.once-upon/<id>/` (a local story is always in the home) | `packages/server-libs/core/src/features/publishing/publish.ts` (`storyDirFor`) |
| 22 | `service` | **copies `chapters.json` and `file-map.json`** into that folder, through the adapter's `copyFileAtomic` | `packages/server-libs/core/src/features/publishing/publish.ts` (`copyFileAtomic`) |
| 23 | `service` | **writes `meta.json`** last, with the head it was told from, through the adapter's `writeJsonAtomic` | `packages/server-libs/core/src/features/publishing/publish.ts` (`writeJsonAtomic`) |
| 24 | `service` | settles the build request | `packages/server-libs/core/src/features/publishing/publish.ts` (`builds.settle(`) |
| 25 | `service` | `settle` finishes it under the lock, if the story matches the request | `packages/server-libs/state/src/queues/requests/builds/index.ts` (`settle`) |

**The tag sees it**

| # | Layer | Hop | At |
|---|---|---|---|
| 26 | `app` | the PR tags poll the status of every PR on the page | `packages/client/extension/src/content/status-book.ts` (`ROUTES.statusMany`) |
| 27 | `app` | the route finds each story, and settles a request its head matches | `packages/server/server/src/routes/catalog.ts` (`statusMany`) |
| 28 | `app` | it asks the service's `storyFinishes`, the same rule `publish` used, then settles under the lock | `packages/server/server/src/routes/catalog.ts` (`storyFinishes`) |

The tag turns to Ready. On `/changes` the panel loads `GET /api/stories/<id>` and docks.

**From the board instead.** A card with a session and a PR but no story has its own Build story. It doesn't queue a request: it types the skill's line into that session's tab.

| # | Layer | Hop | At |
|---|---|---|---|
| B1 | `app` | the card's button, after a confirm | `packages/client/web/public/board/columns/card-parts.ts` (`typeInto`) |
| B2 | `app` | `POST /api/board/type {kind: 'build'}` with the board's key | `packages/client/web/public/board/columns/actions.ts` (`ROUTES.boardType`) |
| B3 | `app` | the route hands it to the Sessions service | `packages/server/server/src/routes/board.ts` (`app.sessions.type(`) |
| B4 | `service` | checks the session is at its prompt, and takes the prompt from the card the board built | `packages/server-libs/board/src/sessions/session-typing.ts` (`build?.session === sessionId`) |
| B5 | `adapter` | **types the line** into the tab: `it2 session run` | `packages/server-libs/adapters/src/iterm.ts` (`'session', 'run'`) |

The click names its card (`card` in the body), so a session that builds for several cards, such as a launcher with three finished authors, gets the clicked card's line (`packages/server-libs/board/src/sessions/session-typing.ts` (`one.id === card`)). On a finished author's own card in Ready for your review or Ready to ship, the line is a plain request naming the branch and its worktree, typed into the session that launched the author, never the slash command: that session decides who runs the skill (`packages/server-libs/board/src/sessions/listening.ts` (`authorBuild`)). When it can't be typed, the card's Copy hands over the line.

**Review, without a story.** A card with a branch and no story or PR, whose work hasn't shipped (a finished author's commit, or a session alone on an unmerged branch), has **Review**. The bridge makes a storyless review: a by-folder local story over the branch's own commits. It opens on the local page, which has the diff, Create pull request and Push, and no Approve. There, seeing the diff and clicking Push or Create pull request is the approval. A told story keeps Approve before Push.

| # | Layer | Hop | At |
|---|---|---|---|
| R1 | `app` | the card's Review button | `packages/client/web/public/board/columns/actions.ts` (`reviewCard`) |
| R2 | `contracts` | `POST /api/board/review {card}`, the board's key | `packages/domain/contracts/src/board/routes.ts` (`boardReview`) |
| R3 | `app` | the route finds the card in the board's own snapshot. The branch and folder are the card's, never the body's | `packages/server/server/src/routes/board-cards.ts` (`review`) |
| R4 | `service` | the base is the merge-base with origin's default branch, the head the branch's name | `packages/server-libs/stories/src/local/index.ts` (`reviewBranch`) |
| R5 | `service` | **writes the story** in the checkout's `.once-upon/`, as `once-upon local` with no chapters does | `packages/server-libs/stories/src/local/index.ts` (`createLocalStory`) |
| R6 | `app` | Create pull request on a storyless review pushes the head the diff was drawn at, with no Approve, and refuses a branch that has moved past it | `packages/server/server/src/routes/pull-request.ts` (`isStoryless`) |

## 2. Ask

A reviewer types a question in the panel's Ask box. It goes into the inbox log, a listening session's wait hands it over, the session answers from the terminal, and the panel's pulse sees the answer.

```mermaid
flowchart LR
  box["Ask box<br/>(panel)"] -->|POST …/questions| route["routes/questions.ts"]
  route --> inbox["Inbox.append"]
  inbox --> log[("inbox.jsonl")]
  wait["once-upon wait"] -->|reads past its cursor| log
  wait --> route2["routeQuestions<br/>(story listener first)"]
  route2 -->|checks and marks, one locked write| handed[("handed.json")]
  wait -->|prints, exits| session["Claude session"]
  session -->|once-upon answer| log
  pulse["panel tick, 5 s"] -->|GET …/pulse| rev["questions_rev"]
  rev -.->|moved| box
```

| # | Layer | Hop | At |
|---|---|---|---|
| 1 | `library` | the Ask form's submit calls the host's `ask` | `packages/client/panel/src/ask/questions/ask.ts` (`opts.ask(`) |
| 2 | `library` | on the local page, `ask` is the panel's shared bridge option | `packages/client/panel/src/host/bridge-options.ts` (`ask`) |
| 2' | `app` | on GitHub, the extension supplies its own `ask` over the service worker | `packages/client/extension/src/content/pages/files-changed/panel.ts` (`ROUTES.questionAsk`) |
| 3 | `contracts` | the route: `POST /api/stories/<id>/questions`, any key of the story's | `packages/domain/contracts/src/story/routes.ts` (`questionAsk`) |
| 4 | `app` | the story route checks the body and appends the question | `packages/server/server/src/routes/questions.ts` (`app.inbox.append(`) |
| 5 | `service` | `Inbox.append` gives it an id and a time | `packages/server-libs/state/src/queues/requests/inbox.ts` (`append`) |
| 6 | `adapter` | **appends a line to `inbox.jsonl`** | `packages/server-libs/adapters/src/stores/fs/files.ts` (`appendText`) |
| 7 | `service` | a running `wait` wakes on the file change and reads past its cursor | `packages/server-libs/core/src/features/listeners/wait/loop.ts` (`unread`) |
| 8 | `service` | `unread` reads from the cursor's byte offset and **writes the cursor** (`cursors/<consumer>.json`) | `packages/server-libs/state/src/queues/requests/inbox.ts` (`unread`) |
| 9 | `service` | which questions this wait takes | `packages/server-libs/core/src/features/listeners/wait/wait-hand.ts` (`questionsToTake`) |
| 10 | `service` | routing, and **writes `handed.json`** under `handed.json.lock`: a question another wait has is skipped, a story's own live listener beats a repo listener (which defers to it), and each question taken is marked as this wait's in the same locked write, so two waits can't both take it | `packages/server-libs/state/src/queues/requests/conversation.ts` (`updateJson`) |
| 11 | `service` | a story built by an agent this session launched is relayed to that agent | `packages/server-libs/state/src/records/listeners/binding.ts` (`relayBinding`) |
| 12 | `service` | marks again under the lock once the relays are known: a relayed question is noted as `via` the agent, so `answer` credits the right session | `packages/server-libs/state/src/queues/requests/conversation.ts` (`noteHanded`) |
| 13 | `service` | **writes the `handling` beat** (`listeners/<consumer>.json`) | `packages/server-libs/state/src/records/listeners/listeners.ts` (`beat`) |
| 14 | `app` | prints the question (with the relay message when it has one) and exits | `packages/server/cli/src/commands/inbox.ts` (`outcome`) |
| 15 | `outside` | the session answers in chat and runs `once-upon answer --question <id> --file …` |  |
| 16 | `app` | `answer` **appends an `answer` line** to `inbox.jsonl` | `packages/server/cli/src/commands/inbox.ts` (`messages.append(`) |
| 17 | `library` | back: the panel's one clock, every 5 s while the tab shows | `packages/client/panel/src/shell/overlay/pulse.ts` (`pulsePoll`) |
| 18 | `library` | one pulse call a tick | `packages/client/panel/src/host/bridge-options.ts` (`ROUTES.storyPulse`) |
| 19 | `app` | the pulse rereads the inbox and answers a rev per part | `packages/server/server/src/routes/story.ts` (`questions_rev`) |
| 20 | `library` | the rev moved, so only the questions are fetched again | `packages/client/panel/src/shell/overlay/pulse.ts` (`moved`) |

## 3. Board refresh

The board page polls `GET /api/board` every 3 s while it's visible and on window focus. The bridge answers from a 2 s cache, or builds the board in stages from a dozen sources.

```mermaid
flowchart LR
  page["BoardApp<br/>usePoll, 3 s"] -->|GET /api/board, board key| route["routes/board.ts data"]
  route --> snap["Board.snapshot<br/>2 s cache"]
  snap --> stages["buildBoard (stages/)"]
  stages --> reg[("~/.claude/sessions")]
  stages --> agents[("agents.jsonl")]
  stages --> stores[("builds, stories,<br/>listeners, backlog …")]
  stages --> gh["GitHub watcher<br/>(what it already has)"]
  snap -->|BoardData| page
```

| # | Layer | Hop | At |
|---|---|---|---|
| 1 | `app` | the page's root component polls the board route | `packages/client/web/public/board/use-board-poll.ts` (`usePoll`) |
| 2 | `library` | `usePoll`, the Preact hook | `packages/client-libs/bridge-client/src/use-poll.ts` (`usePoll`) |
| 3 | `library` | over `createPoll`: a timer while visible, and the window's focus | `packages/client-libs/bridge-client/src/poll.ts` (`schedule`) |
| 4 | `contracts` | the route: `GET /api/board`, the token or the board's key | `packages/domain/contracts/src/board/routes.ts` (`board`) |
| 5 | `app` | the page's transport sends its key (the `#key=` fragment, or the cookie on a proxy name) | `packages/client/web/public/board.ts` (`transport`) |
| 6 | `app` | the bridge recognizes the board's key (`packages/server/server/src/api-call.ts` (`sameToken`)), and lets it reach only the routes whose table entry allows it; any other route is a 403 | `packages/server/server/src/api-call.ts` (`boardKeyMay`) |
| 7 | `app` | the route | `packages/server/server/src/routes/board.ts` (`app.board.poll(`) |
| 8 | `service` | a 2 s cache, one build in flight for every caller, and a generation so a stale build can't refill it | `packages/server-libs/board/src/index.ts` (`async snapshot(`) |
| 9 | `service` | the build gathers its context and runs the stages | `packages/server-libs/board/src/stages/index.ts` (`buildBoard`) |
| 10 | `service` | the stages, in order | `packages/server-libs/board/src/stages/index.ts` (`buildBoard`) |
| 11 | `service` | live sessions, their status, branches and repos | `packages/server-libs/board/src/sessions/session-sources.ts` (`liveRegistry`) |
| 12 | `adapter` | **reads `~/.claude/sessions/<pid>.json`**, live pids only | `packages/server-libs/adapters/src/claude-sessions/live-sessions.ts` (`liveRegistry`) |
| 13 | `service` | the agents, from the registry (read up front with the other inputs) | `packages/server-libs/board/src/stages/inputs.ts` (`loadInputs`) |
| 14 | `service` | **reads `agents.jsonl`** (only what was appended since this process last read it: `events-file.ts`) and folds its events into one view per agent. (Nothing else is read: the ledger and progress files are logs the registry writes, not input.) | `packages/server-libs/state/src/records/agents/read.ts` (`foldAgentEvents`) |
| 15 | `service` | the works: PR and local stories, pending builds, and a stored card that has a PR (asked of GitHub by its number) | `packages/server-libs/board/src/stages/works.ts` (`collectWorks`) |
| 16 | `service` | what else is known of each session: listeners, voice, blank sessions, titles, status lines | `packages/server-libs/board/src/stages/sessions.ts` (`readSessionFacts`) |
| 17 | `service` | cards for the works, with PR details from what the GitHub watcher last heard | `packages/server-libs/board/src/stages/cards.ts` (`buildCards`) |
| 18 | `service` | each card's column | `packages/server-libs/board/src/stages/card-columns.ts` (`columnOf`) |
| 19 | `service` | the column rules | `packages/server-libs/board/src/columns/index.ts` (`columnOf`) |
| 20 | `service` | every stored card, folded from **`backlog.jsonl`** (old claim rows included); the listed ones (`source: backlog`) are the Backlog's items, and the rest are joined to runs, sessions and works by id (ADR-29) | `packages/server-libs/board/src/stages/build-gather.ts` (`state.backlog.items(`) |
| 21 | `service` | which agents' runs name which Backlog card | `packages/server-libs/board/src/stages/agents.ts` (`runViews`) |
| 22 | `service` | the lanes, by repo | `packages/server-libs/board/src/stages/lanes.ts` (`groupLanes`) |
| 23 | `contracts` | back: the answer's shape | `packages/domain/contracts/src/board/types.ts` (`BoardData`) |
| 24 | `app` | the root component draws the regions, and Preact's keyed diff keeps focus, scroll and typed text | `packages/client/web/public/board.ts` (`Columns`) |

After the build, `Board` hands what the build learned (`packages/server-libs/board/src/stages/learned.ts` (`learnCards`): the works, sessions, PRs seen merged or open) to the card keeper (`packages/server-libs/core/src/features/cards/card-keeper.ts` (`CardKeeper`)), which stores a card for each piece of work that has none, or links the facts a card lacks (`packages/server-libs/state/src/queues/backlog/ensure.ts` (`ensureCard`)). The build itself writes nothing, a build that learns nothing new writes nothing, and a keeper failure is logged and never reaches the page.

The column regions are split by card type under `packages/client/web/public/board/columns/` (`layout`, `card`, `agent`, `actions`, `blank`, `listeners`, `editors`, with `columns.ts` putting the columns together).

## 4. Start listening

A reviewer clicks **Start listening** under the Ask box (or on a PR page's notice, or the board). The bridge finds an idle session in the repo's checkout and types `/once-upon-listen <repo>` (or `--story <id>`) into its iTerm tab. The session's wait then beats, and the panel's light turns green.

```mermaid
flowchart LR
  btn["Start listening<br/>(panel)"] -->|GET sessions| svc["Sessions.storyListenSessions"]
  svc --> cand["listenCandidates<br/>(last snapshot)"]
  btn -->|"POST type {kind: listen}"| type["Sessions.type"]
  type --> it2["typeLine<br/>it2 session run"]
  it2 --> tab["Claude session"]
  tab -->|once-upon wait| beat[("listeners/&lt;consumer&gt;.json")]
  pulse["panel pulse"] -->|listening| beat
```

| # | Layer | Hop | At |
|---|---|---|---|
| 1 | `library` | the panel's button asks the host for sessions | `packages/client/panel/src/components/status-light/listen.ts` (`clickStart`) |
| 2 | `library` | none, one, or a chooser | `packages/client-libs/ui-kit/src/listen.ts` (`listenPlan`) |
| 3 | `app` | on GitHub: `GET /api/board/listen-sessions`, with the token through the service worker | `packages/client/extension/src/content/listen.ts` (`ROUTES.boardListenSessions`) |
| 3' | `app` | on the local page: the story's own route, with the story's key (the board's routes need the board's key) | `packages/client/web/public/local/mount.ts` (`ROUTES.storyListenSessions`) |
| 4 | `app` | the board route | `packages/server/server/src/routes/board.ts` (`app.sessions.storyListenSessions(`) |
| 4' | `app` | the story route, still through `Board`'s one-line delegate (ADR-16) | `packages/server/server/src/routes/story-listen.ts` (`app.board.storyListenSessions(`) |
| 5 | `service` | the story's repo, then the idle sessions in its checkout | `packages/server-libs/board/src/sessions/sessions.ts` (`storyListenSessions`) |
| 6 | `service` | candidates from the last board snapshot: never the voice session or one already listening | `packages/server-libs/board/src/sessions/listening.ts` (`listenCandidates`) |
| 7 | `library` | the reviewer picks (or there's one): the host's `start` | `packages/client/panel/src/components/status-light/listen.ts` (`opts.listen!.start(`) |
| 8 | `app` | on GitHub: `POST /api/board/type {kind: 'listen'}` | `packages/client/extension/src/content/listen.ts` (`ROUTES.boardType`) |
| 8' | `app` | on the local page: `POST /api/stories/<id>/listen`, then the delegate | `packages/server/server/src/routes/story-listen.ts` (`app.board.type('listen'`) |
| 9 | `app` | the board route | `packages/server/server/src/routes/board.ts` (`app.sessions.type(`) |
| 10 | `service` | `Sessions.type`: is the session at its prompt | `packages/server-libs/board/src/sessions/sessions.ts` (`typeable`) |
| 11 | `service` | the same rule as the offer, against a fresh snapshot | `packages/server-libs/board/src/sessions/sessions.ts` (`this.feed.snapshot(`) |
| 12 | `service` | the bridge makes the line itself, and the body never carries text: `/once-upon-listen <repo>` for the repo, or `--story <id>` for the story scope (`packages/server-libs/board/src/sessions/listening.ts` (`listenStoryPromptFor`), chosen at `packages/server-libs/board/src/sessions/session-typing.ts` (`listenStoryPromptFor`)) | `packages/server-libs/board/src/sessions/listening.ts` (`listenPromptFor`) |
| 13 | `adapter` | **types it** into the tab found from the session's tty | `packages/server-libs/adapters/src/iterm.ts` (`typeLine`) |
| 14 | `outside` | the session runs the once-upon-listen skill, which starts `once-upon wait` in the background |  |
| 15 | `service` | the wait **writes its `waiting` beat** every 5 s | `packages/server-libs/core/src/features/listeners/wait/wait-start.ts` (`beat`) |
| 16 | `app` | back: the pulse says whether a listener is live for the story or its repo | `packages/server/server/src/routes/story.ts` (`Listening`) |
| 17 | `library` | the light turns green | `packages/client/panel/src/shell/overlay/pulse.ts` (`moved`) |

## 5. An agent's run, through to its card landing

A launching session registers an agent's run on a Backlog card, which is all it takes to hold the card: there is no claim (ADR-29), and the card's runs say who works it (an agent started with no card stores one of its own first). The agent beats as it works and finishes with the commit it made. A deploy then marks the card done by that commit; where there is no deploy, the bridge marks it by its branch when the PR merged (hops 24 to 27). Every step is a CLI command over append-only files: no HTTP.

New commits on a branch the user already pushed are round 2 of the same card, not a new one: the board puts the card back in Ready for your review while its branch has commits `origin` lacks (the worktree's unpushed count, then the `ls-remote` count), and `dispatch` and `agent start` derive the round's base from the local `origin/<branch>` ref (never stored, so the files above are unchanged) for the critic's diff and the story, which cover only the new commits. A fixer's commit carries a story approval only while the approved commit is not on origin; a push spends it.

```mermaid
flowchart LR
  start["agent start"] --> reg[("agents.jsonl")]
  link["dispatch of a fixer: link"] --> bl[("backlog.jsonl")]
  beats["once-upon beat"] --> reg
  finish["agent finish --commit"] --> reg
  board["board (flow 3)"] -.->|reads| reg
  board -.->|reads| bl
  deploy["deploy-local.sh"] --> land["backlog land"]
  land -->|recorded tips| reg
  land -->|done events| bl
```

**Register**

| # | Layer | Hop | At |
|---|---|---|---|
| 1 | `app` | `once-upon agent start <name> --role author --card <id> …` (a parent session's own work: `once-upon agent start --self --role author --card <id> …`, which mints the name `self-XXXXXX`; with no `--card`, an author, helper or research start first stores a card, `source: agent`, or joins the open card on its branch) | `packages/server/cli/src/commands/agent/index.ts` (`startRun(`), which runs `packages/server-libs/core/src/features/runs/start/run.ts` (`startRun`), whose registry call is in `packages/server-libs/core/src/features/runs/start/card-plan.ts` (`registry.start(`) |
| 2 | `service` | `AgentRegistry.start` checks the fields (the card exists and is open, one author at a time, a critic or fixer names its card, the card's repo and branch are the run's and a typed `--kind`, `--repo`, `--branch`, `--pr` or `--lane` beside `--card` is refused: ADR-25) and gives the run an id | `packages/server-libs/state/src/records/agents/registry/index.ts` (`AgentRegistry`) |
| 3 | `adapter` | **appends a `start` event to `agents.jsonl`** | `packages/server-libs/adapters/src/stores/agents-file.ts` (`appendAgentEvent`) |
| 4 | `service` | and a log line to the ledger file through the adapter's `appendLine`, when `board_ledger_file` is set (a mirror for the status line, the iTerm hook and people; the board never reads it) | `packages/server-libs/state/src/records/agents/registry/mirror.ts` (`appendLine`) |
| 5 | `app` | the editor launches an agent with `once-upon dispatch <card> --role author …`, which makes hops 1 to 4 for it and prints the Agent call and its brief | `packages/server/cli/src/commands/dispatch.ts` (`dispatchRun(`) |
| 6 | `service` | `dispatchRun` writes nothing else for an author (a second open author is the registry's refusal at hop 2); a fixer's start links the worktree it verified to the card | `packages/server-libs/core/src/features/runs/dispatch/index.ts` (`store.link(`) |
| 7 | `adapter` | **appends a `link` event to `backlog.jsonl`** (a fixer only) | `packages/server-libs/adapters/src/stores/backlog-file.ts` (`appendBacklogEvent`) |
| 8 | `app` | `once-upon backlog start <id> --branch <b>` starts a card on a branch (the retired `backlog claim --branch` did the same) | `packages/server/cli/src/commands/backlog/backlog-card.ts` (`store.start(`) |

**Work and beats**

| # | Layer | Hop | At |
|---|---|---|---|
| 9 | `outside` | the agent runs `once-upon beat <name> N/M <step> "<note>"` (`fnm exec --using=24 once-upon beat …` from a shell not on Node 24) |  |
| 10 | `app` | `beat`, which also writes the progress line for an agent that has no open run (`agent beat` is the same without that) | `packages/server/cli/src/commands/beat.ts` (`registry.beatOrLog(`) |
| 11 | `service` | **appends a `beat` event** | `packages/server-libs/state/src/records/agents/registry/index.ts` (`beat`) |
| 12 | `service` | the board reads both files on each build (flow 3, hops 13–14 and 20): the card its runs name sits in the column its runs say, with its agents on it (`runViews`) | `packages/server-libs/board/src/stages/agents.ts` (`runViews`) |
| 13 | `service` | once the author finishes, the card waits for its critic before Ready to ship, and an open fix round keeps it Working (the table: `packages/server-libs/state/src/queues/backlog/phase/index.ts` (`cardPhase`)) | `packages/server-libs/board/src/stages/card-phases.ts` (`cardPhase`) |

**Finish and land**

| # | Layer | Hop | At |
|---|---|---|---|
| 14 | `app` | `once-upon agent finish <name> --state done --commit <sha> --branch <b> --card <id>` | `packages/server/cli/src/commands/agent/index.ts` (`finishRun(`), through `packages/server-libs/core/src/features/runs/finish-run.ts` (`.finish(`) |
| 15 | `service` | **appends a `finish` event** with the commit as its result (an author finishing `done` in a checkout on its branch gets git's HEAD, not a typed sha it did not make) | `packages/server-libs/state/src/records/agents/registry/index.ts` (`finish`) |
| 16 | `outside` | the main session deploys: `scripts/deploy-local.sh --yes <branch>` fast-forwards main and restarts the bridge |  |
| 17 | `app` | after the deploy, the script runs `backlog land` over the range that went live | `scripts/deploy-local.sh` (`backlog land`) |
| 18 | `app` | `land` reads the commit each agent's finish recorded | `packages/server/cli/src/commands/backlog/mark.ts` (`recordedTips`) |
| 19 | `service` | the last recorded commit per card | `packages/server-libs/state/src/queues/backlog/recorded-tips.ts` (`recordedTips`) |
| 20 | `service` | which cards' commits went live: the recorded tip itself is in the range; or a commit with its patch id is (a rebase or a clean pick); or, for a batch deploy's picked sha whose patch changed, the commit with the tip's author stamp (`packages/server-libs/state/src/queues/backlog/landing/index.ts` (`pickOf`)) | `packages/server-libs/state/src/queues/backlog/landing/index.ts` (`landItems`) |
| 21 | `adapter` | `git rev-list` over the range | `packages/server-libs/adapters/src/git/history.ts` (`commitsInRange`) |
| 22 | `app` | each matched card is marked done at its sha | `packages/server/cli/src/commands/backlog/mark.ts` (`store.done(`) |
| 23 | `service` | **appends a `done` event** to `backlog.jsonl` | `packages/server-libs/state/src/queues/backlog/store/index.ts` (`done(id: string`) |

A card the script couldn't match is printed, to close by hand with `once-upon backlog done <id> --sha <sha>`. A card on hold (`backlog hold`) is paused, not exempt: a deploy that lands its commit closes it like any other (a done or a drop clears the hold).

**Or land by merged PR** (a repo with no `deploy-local.sh`; the card needs a branch, a repo and a start, and no author run)

| # | Layer | Hop | At |
|---|---|---|---|
| 24 | `service` | each board build (every 2 s at most) kicks the landing in the background and never waits for it | `packages/server-libs/board/src/index.ts` (`landMerged`) |
| 25 | `service` | one run at a time; an unheld card with a repo and branch and its work begun (started or named by a run) is asked about once per 10 minutes, 20 at most a kick, each ask timed out | `packages/server-libs/state/src/queues/backlog/landing/merged.ts` (`private async run(`) |
| 26 | `adapter` | `gh api graphql` asks for the merged PRs of the card's branch: head in the card's repo, into the default branch | `packages/server-libs/core/src/features/review/merged-pr.ts` (`ghMergedCheck`) |
| 27 | `service` | merged at or after the card's work began: **appends a `done` event** at the merge commit with `merged_at`, `by: merged-pr` (the card's `landed_at` is the merge time), and the board drops its kept answer | `packages/server-libs/state/src/queues/backlog/landing/merged.ts` (`this.store.done(`) |

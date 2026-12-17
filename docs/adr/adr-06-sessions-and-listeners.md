# ADR-06: Claude sessions and listeners as the working side

> Paths in this ADR are as of its date. The code has moved since; `docs/flows.md` and ADR-26 cite where it lives now.

Descriptive, of the code on main at 7fa8447 (11/4). Since 11/5: the queue code is in `packages/core` (`queues/requests/` was `services/inbox/`, `records/listeners/` was `services/listeners/`, ADR-20), and `wait` is core's listening service (11/5, `packages/core/src/features/listeners/`: `wait.ts` is the loop, `service.ts` the one way in for the CLI, the HTTP app and the board, enforced by the `listening-through-service` rule; the CLI's `packages/cli/src/commands/inbox.ts` only parses flags and prints). The heartbeat, binding and history files stay in `records/listeners/`, because the request queues read heartbeats to route a claim. The decision is unchanged.

## Context

Questions, Build story, Update, Rebuild and Fix before push all need a model working in the repo's checkout, with the reviewer's tools and permissions. The bridge has no model, no API key and no agent loop of its own.

## Decision

- **The bridge only queues.** Questions go to `inbox.jsonl`, build, update and rebuild requests to `builds.json` (one per PR, or `story:<id>`), and fix requests to `fixes.json`.
- **A Claude Code session does the work by running `once-upon wait` as a background task** (the once-upon-listen skill). The wait writes a heartbeat every 5 s (`listeners/<consumer>.json`, written by `packages/state/src/records/listeners/listeners.ts`), blocks on `fs.watch` plus a 2 s poll, and exits when it has something. The exit wakes the session, which handles the request and starts the wait again.
- **Scopes and routing** (`packages/state/src/queues/requests/conversation.ts`, `builds.ts`, `fixes.ts`): `--story <id>` beats `--repo owner/name`, which beats a catch-all wait. A repo wait defers a story's questions to that story's live listener and takes them back when it goes quiet (`*.deferred.json`). Build and Update requests go only to repo waits.
- **Claims.** A wait claims each build request (`claimed_by`, `claimed_at`) in the same locked write that hands it out (`packages/state/src/queues/requests/queue.ts`), so two waits can't both take it. A claim goes stale after 30 min without `builds --start`. Fix requests are claimed with no expiry, and the reviewer's remedy is Take back. Questions are handed once (`handed.json`) and never re-handed: `routeQuestions` checks that no other wait has a question and marks it as this wait's in one write under `handed.json.lock`, so two waits on one repo can't both take it.
- **Liveness.** A listener is live while its waiting beat is under 15 s old with a live pid, or for 10 min after a handover ("answering"). `working` keeps a handling beat fresh.
- **Natural end.** A `--repo` wait stops itself when no page has shown its stories for 10 min (`seen.json`, written from page polls), or on the board's Stop listening (`listener-stops.json`). A `--story` wait has no idle stop (11/24: an idle wait costs no tokens, and a listener that stopped while the reviewer was still reading heard nothing of their notes): it keeps waiting while the story is in review and stops once it is not (approved, or deleted). It never stops while it holds a claim. It prints "Stopped listening", and the skill treats that as final.
- **Stops by session and by tab.** A tab in the background does not pulse, so the panel and the local page send a slow 'still open' signal instead (`POST /api/stories/<id>/seen`, about once a minute): it only notes the story as seen, so a reader whose tab sits in the background keeps the repo listener, and only a closed tab or a browser that stops its timers lets the idle window run out. Any wait that has a Claude session also stops, `--keep` or `--no-auto-stop` or not, once that session's process is gone or the session has sat idle for an hour (`SESSION_IDLE_MS`, the prompt-cache window) by its registry entry, judged over two looks in a row. `--keep` skips a story wait's own stop and a repo wait's idle stop, so the board's Stop listening still ends a repo wait; `--no-auto-stop` does not. Each stop is logged to `<home>/listeners.log`.
- **Identity is the `--consumer` string**: `repo-<owner>-<name>`, `story-<id>`, or a name you pass. It's what the panel shows ("Answered by …").
- **Getting a session listening.** The once-upon skill starts a `--story` wait after a build, and **Start listening** is on every surface: under the Ask box in the panel (GitHub and the local page), in the notice on PR lists and a PR's Conversation tab, and on the board. It types `/once-upon-listen <repo>` (or `--story <id>`) into an idle iTerm tab (ADR-11). The Copy prompt button is gone, and a session without the skill gets a line to type by hand.
- **A story built by a named subagent is bound to it** (`packages/state/src/records/listeners/binding.ts`, `state/<id>/agent.json`, set by `--agent` on `publish` or `local`, or `once-upon bind`). A subagent can't wait, because its background tasks end when it hands back. So the session that launched it runs the wait (`wait --story`, or any wait it already has), and what comes in on the story is printed with a message to `SendMessage` to the agent (`packages/core/src/features/listeners/relay.ts`, `relayEntryMessage`): a question, a Rebuild, and on a local story a Fix before push request or an Approve, when the agent is a registered author (`mayRelay`). Only a wait in the owning session relays. The agent answers with `once-upon answer`, reports a fix with `once-upon fixed` and publishes a rebuild itself. When `SendMessage` can't reach it, the session never edits in the agent's place: a fix or rebuild is failed back (`relayFallback`). A binding is ignored once it's a day old or its session has ended, and `--no-relay` turns it off for one wait.
- **Voice questions and live status.** `once-upon ask --story <id> --text … [--voice]` files a question as the Ask box does, so the voice session can ask aloud. A session says what it is doing with `once-upon asking` (`asking.json`), and the panel shows the question as being worked on, then as gone quiet after 5 minutes of silence. Answers are flagged New until the reviewer has had them in view.
- **`approved` entries.** Approve on a local story appends an `approved` line to the inbox, and `wait` hands it to the story's listener, or to a repo listener when no story listener is live (`approvalsToTake`).

## Consequences

- No model runs unless a session is listening. The panel shows Queued, the light amber, and the PR tags a notice.
- The work runs with the session's own permissions and context. The safety rules are in the skills (ADR-13). A bound subagent answers from its own context, which is the point of the relay.
- **A relay needs the launching session to be the one that hears the question.** A repo or catch-all listener in another session takes it like any other and answers without the agent's context. Once the binding is stale, every listener does.
- **Work lost when a session dies mid-request.** A handed question is never re-handed. A claimed fix request stays "building" until Take back. A wait killed between advancing its cursor and printing loses those questions for that consumer (`state-map.md` §7.3).
- **Name collisions are silent.** Two sessions listening for one repo with the default consumer share one cursor and one beat file, and the bridge sees one listener.
- Each wake-up is a model turn in the listening session. A busy repo means many turns.
- `seen.json` comes from polling, so auto-stop depends on pages polling (ADR-10). A browser that throttles timers in background tabs can let a listener stop while the tab is still open.

## Open questions

1. Should a question whose handling beat has expired, with no answer, go back to the queue? The panel now says it has gone quiet, and nothing picks it up.
2. Should fix claims expire like build claims, or be refreshed by `working`?
3. Should `wait` refuse to start when a live listener already has its consumer name?
4. Should `wait` advance its cursor only after it has printed what it took?
5. Should the bridge start a headless session (`claude -p`) for a queued request, instead of relying on someone typing into a tab?

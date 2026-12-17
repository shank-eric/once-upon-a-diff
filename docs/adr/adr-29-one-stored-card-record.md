# ADR-29: One stored card record for every card source: a card is a row in backlog.jsonl whatever created it, and the board joins runs, sessions and works to that card

> Paths in this ADR are as of its date. The code has moved since; `docs/flows.md` and ADR-26 cite where it lives now.

Decided 11/17 by Eric (the fact walkthrough of 11/17, the plan and its two plan checks for `stored-card`; his answers of 11/18 and his decision on the PR window, 11/18 at about 12:40 PM ET), built in five branches (A to D1, below) and written up here on 11/23 as descriptive of the code on main at d969bc14. It supersedes [ADR-27](adr-27-implicit-cards-live-in-the-registry.md) in full (an implicit card is a stored card now), supersedes the claim paragraph of [ADR-25](adr-25-the-card-owns-its-runs.md) and its follow-up (a), and updates [ADR-26](adr-26-the-data-model.md) (the `backlog.jsonl` row, How the stores join, Who starts what, and the sentence that a board snapshot never writes). ADR-25's rule that a run names its card, and its phase table, stand.

## Context

Eric, 11/17: "get all of this into one single consistent data set, whether the card was created from the backlog or came from any of these other places."

Until this ADR one kind of card was a record: a `bl_` card in `backlog.jsonl`. Everything else the board showed was rebuilt on every read and joined by names:

- a PR, story, build-request or session-branch card was a `Work` (`board/src/stages/works.ts`), made from GitHub lists, story folders and `builds.json` on each build;
- an agent card was a ledger run (`stages/agents.ts`), and an implicit card (ADR-27) was only the `ic_` id on its first run's start row;
- a session card was a live session plus a branch lookup (`stages/sessions.ts`).

They met in `cardOnBranch` (repo and branch name equal, `state/src/queues/backlog/index.ts`) and in `agents.ts`'s own branch join. The 11/17 trace found the same fact (branch, repo, PR number, worktree, landing time) recorded three ways or not at all: the PR number was on no card, a finished card with no branch fell to row 7 and vanished, a started card with no session was shown Working on a guess, the claim lapsed silently after 2 h, and `landed_at` was the time of the write, not of the merge. ADR-27 had kept implicit cards out of `backlog.jsonl` for three reasons (11/6): `agent start` would write two files with no atomicity, `backlog.jsonl` had no incremental reader and would grow about 57 cards a day, and `records/` cannot write a file of the tier above it. Each has an answer now (Why ADR-27's reasons no longer hold).

## Decision

- **A card is one folded record, and every piece of work has one.** Whatever created it (`backlog add`, `agent start`, a session, a PR, a story, a build request), a card is an `add` event in `backlog.jsonl` and the later events on its id. The file keeps its name (ADR-26: a spelling change is a migration, so none is made). The id of a new card is `bl_` and a suffix whatever its source (`newId('bl')`). An `ic_` id already on run rows stays valid (`BACKLOG_ID_RE` is unchanged) and is stored by `card backfill`; nothing mints one any more.
- **The record.** What `BacklogItem` already had (id, title, note, repo, branch, state open|started|dropped, started_at, landed_at, landed_sha, hold, someday, added_by, added_at) plus:
  - `source`: `backlog` | `agent` | `session` | `pr` | `story`, what created it. Old rows read as `backlog`. It decides whether a card is listed (below), never a column.
  - `worktree`: the checkout the work is in (a path). `agent start` stores it only when git says the run's cwd is on the run's branch (a dispatched author starts in the main checkout and makes its worktree after, so there is none yet); dispatch links the verified worktree of a fixer; the keeper links the linked worktree a session is on. The repo's main checkout is never stored; the board's readers take a stored path only when git lists it as a linked worktree of the card's repo (dispatch and the landing's notes archive read it without asking git: a card with no path is worked where git has its branch checked out, else at the convention path, and its notes folder is the one next to its repo's known checkout), and Clean up clears it (`unlink`) from the open cards that stored the folder it removed. An old claim row's worktree is the default, and finish reads it.
  - `pr`: the PR number, written only from a GitHub answer (or by `card link --pr N`, which checks gh's head branch), never from an agent's typed value; the repo is the card's.
  - `story`: the story id, written by the keeper from the story on the work, by a storyteller's finish or hand-back, and by `backlog edit --story` for a repair. Stories keep no card id (Eric, 11/17: a card exists long before any story).
  - `session`: the full id of the Claude session that made a `session` or `agent` card.
  - `landed_at` is the PR's GitHub `merged_at` when known: the `done` event carries it (`merged_at`), `at` stays the write time.
- **Runs are not stored on the card.** A run names its card (ADR-25) and the card's runs are read by that, as before. A copy would be a second source for a fact the registry already holds, and it could disagree. The run row is unchanged.
- **New events.** `add` takes `source`, `worktree`, `pr`, `story`, `session`. `link` is new: `{op:'link', id, repo?, branch?, worktree?, pr?, story?, session?, by}` sets only the fields it carries, on a card that is not dropped or landed, and never touches state, `started_at`, `landed_*` or `someday`. `done` takes `merged_at`. Schemas are lenient on read and strict on write (`backlog-events.ts`, `strict.ts`).
- **Who writes, and when.** The first writer to learn a fact writes it once, onto the card; a later identical fact writes nothing.

| Source | Writer | When | Writes |
|---|---|---|---|
| `backlog add` (CLI, board Add) | `BacklogStore.add` | on add | `add` source `backlog` |
| `agent start` with no `--card` (author, helper, research; not critic, fixer, storyteller) | `startRun` (core), before the run row | every start | `ensureCard` with source `agent`; the id goes on the run row. A start on a branch whose card is still open joins that card and says so (`--new-card` makes another). The registry no longer mints; a refused start leaves an idle `source: agent` card, which the board never shows and compaction removes |
| `agent start` on a card | `startRun` | after the registry accepts the start | `link` branch, repo and (when git agrees) worktree, as ADR-25's "run first, then the card" |
| `dispatch` of a fixer | `dispatchRun` | when it takes the card | `link` the fixer's worktree, the one it verified (`worktreeProblem`) |
| `agent finish` | the registry's `finish`, and `finishRun`'s `beforeFinish` | every finish | an author's finish `done` reads git in the card's worktree (else the run's cwd) when it is on a feature branch equal to the run's: HEAD is the commit unless the typed `--commit` is HEAD or behind it; a typed commit that is not in its history is replaced, with a warning. The card with no branch takes the one git found, before the finish row |
| a live Claude session with no run of its own, on a feature branch of a repo GitHub's lookup answered for | the card keeper, after a board build | the first build that sees it | `ensureCard` source `session`, with its session id |
| a PR of yours opened in the last 24 hours, or a PR with work (a story or local story, a build in flight, a session on it) | the card keeper | the build that first sees it | `ensureCard` source `pr` (a PR GitHub answered for), else `story`, else `session`; or `link` on the card already on its branch |
| a story linked to a card | the keeper, a storyteller's finish and hand-back, `backlog edit --story` | when learned | `link story` |
| a merged PR | `MergeLander` (a listed card), the GitHub watcher (a stored card, by repo and PR number or story) | when GitHub says merged | `done` with `merged_at` and the merge sha |
| a deploy that contains the card's recorded commit | `landing/index.ts` | at deploy | `done` with the sha |

- **`ensureCard` is the one place a card is found or made.** Under the file's lock it looks for a card that is not dropped or landed by (1) an explicit id, (2) repo and PR number, (3) repo and branch (a feature branch only: `isFeatureBranch` refuses a default branch or a detached HEAD; among cards on one branch the one with a PR or story, then a listed one, then the oldest), (4) for a session card, the session; a hit is `link`ed with only what it lacked, a miss is an `add`. Two writers racing (a CLI start and the bridge's keeper) therefore make one card. The keeper never starts a new card on a branch whose card is another PR's, or a PR seen merged or closed: new work on a reused branch name is a new card.
- **Stored is not listed.** `BacklogStore.items()` is every stored card (a lookup by id reads it); `listed()` is the cards with `source` `backlog`, and every reader that decides what a card is or shows (the Backlog column, `backlog list`, doctor, landing, the editor's slots) takes `listed()`. A card is listed when someone added it or adopted it (`backlog adopt` links `source: backlog` onto the stored card instead of adding a second). Cards of the other sources are never drawn by themselves: they show only through a run, a work or a session that names them, so an agent card with no open run, no PR, no story and no live session is idle and invisible, a finished agent card ages out by the existing timers, and its record stays. A card that is only the record of finished helper or research runs (not listed, held or someday, no branch, PR, story or attach, every run naming it ended) counts as closed to the compaction of `agents.jsonl`, so its runs go a week after they ended and the card by the idle rule, which keeps a held or someday card and any card another open card waits for.
- **The keeper's rules are narrow** (Eric, 11/18). A PR is stored only when it has work, or is yours and was opened in the last 24 hours (`createdAt` from GitHub; `NEW_PR_MS`, `board/src/stages/learned.ts`). An old PR of yours and a PR waiting on your review with no work get no card; the board keeps finding them from GitHub's lists. This replaces the first draft's `card-keeper.json` ("opened after the keeper began"), which was a file to stop a restart carding every open PR: the 24 hour window bounds the same storm with no file, and survives deleting the home. At most 40 writes a build (the rest wait for the next), a failed card is left alone for 5 minutes and logged once, and a build that learns nothing new takes no lock and writes nothing.
- **The board reads stored cards.** A run that names a stored card nobody listed is one agent card; a session is placed by the card its runs name before it is guessed from its own branch; a stored card with a repo and PR number that no work has becomes a work (asked of GitHub by number, so a renamed head keeps its card, and `cardRiddenOn` matches the PR number before the attach's branch); a landed stored PR card is a merged work for the Done hour. The cardless-session branch join is gone; the started-card "Working" guess is gone (a started card nothing names is a Backlog card). PRs with no stored card are still rebuilt from GitHub's lists as before, so "the board stops rebuilding cards" holds for work only, which is why the title says what the board joins and not what it stops reading.
- **Live status stays read fresh.** PR state, draft, threads, checks, approvals, unread answers, story review state, session liveness, worktree scan facts and run states are never stored on the card. What is stored is what makes the join: ids and the one-time facts.
- **Landing is recorded once, on the card.** `landed_at` is `merged_at`; a second `done` can only move it earlier and keeps the first sha. `merged.json` is still read, for stories merged before this and for PRs no stored card holds; the inbox drop and the PR-state merged check for card-less PRs are unchanged.
- **Git is the truth for git facts.** At finish the commit, branch and push state come from git in the card's worktree. The agent still says when it is done and gives its outcome, question or findings. Any fact git cannot give (no checkout, gone, detached, slow, or a run that is not an author finishing `done`) falls back to what was typed, with no warning.
- **The build stays pure, and the bridge keeps the cards.** `buildBoard` returns what it learned (`LearnedCards`: works, sessions, PRs ended and open) beside the board and writes nothing; `Board` hands that to the card keeper after each build, and the keeper is the bridge's own writer, as the watcher is for `reviewed.json`. This is the one exception to ADR-26's "a board snapshot never writes", which now reads: the build writes nothing; `Board` writes through the keeper. No route that reads writes, and the CLI never calls the keeper (ADR-15). At bridge start, with the keeper on, `card backfill` (stored ids only, not `--cardless`) runs first, so the keeper never stores a second card on a branch an `ic_` card already holds.
- **Compaction keeps the file small.** `doctor --fix` drops a whole card (all its events) only when `source` is not `backlog`, no run in the retained `agents.jsonl` names it, no `move` names it as `before`, and it is closed (dropped or landed) more than 14 days ago, or is an idle `agent` or `session` card with no PR and no story whose latest event is that old and whose session is not live. A card with a PR or story goes only by closing.
- **The claim goes (built 11/23, `drop-claim`).** A card's owner is its latest open run. The `claim` and `assign` events are read as before (a claim row gives the card its worktree until a `link` says another, and ends someday) and nothing writes them; `liveClaim`, `CLAIM_GRACE_HOURS`, the "claimed, pending" Working and the "has no claim" refusal are gone. A second author is refused by the open-author check that already existed (`refuseSecondAuthor`): it blocks a running, plan or fixing author, so a dispatch is allowed while the card's author is parked at a question or a story review, as a fixer always was. An editor's slots read the run's launching `session`, else its `sid`. `backlog claim` stays one release as a no-op (`--branch` still starts the card).
- **Wire shape.** `BoardCard.kind` stays `work | session | agent | backlog`, so the pages do not change.

### Where the card record comes from, and what the board reads

```mermaid
flowchart TB
  CS["Claude sessions<br/>~/.claude/sessions/(pid).json"]
  TR["Claude subagent transcripts"]
  GH[("GitHub via gh")]
  GIT["git in the card's worktree"]
  CLI["once-upon CLI<br/>backlog add, agent start, dispatch"]
  subgraph ours["~/.once-upon (ours)"]
    direction TB
    HS["hook status"]
    AG["agents.jsonl<br/>runs: card id, sid, name, kind, outcome"]
    CARD["card record in backlog.jsonl (every source)<br/>repo, branch, worktree, PR#, story id, session<br/>no claim (built 11/23)"]
    GA["github-answers.json"]
    ST["story folder + state/"]
  end
  VIEW(["board: column + chips"])
  CLI -->|"once: add, or link repo, branch, worktree"| CARD
  CLI -->|"run row names the card"| AG
  CS -->|"once: a new session on a feature branch makes a card (the keeper)"| CARD
  CS -->|"live: busy/idle sets Thinking or Research"| VIEW
  HS -->|"live: Waiting / Done"| VIEW
  TR -->|"live: file changed recently = run alive"| VIEW
  AG -->|"card id: runs are read by it"| CARD
  AG -->|"live: run state sets the column"| VIEW
  GIT -->|"once, at start: branch, worktree"| CARD
  GIT -->|"once, at finish: branch, if the card has none"| CARD
  GIT -->|"at finish: commit, branch"| AG
  GIT -->|"live: pushed or not (Ready split)"| VIEW
  GH -->|"PR state, author, threads, checks"| GA
  GA -->|"once: a PR of yours under 24 h old, or with work, gets PR# (the keeper)"| CARD
  ST -->|"once: story id (the keeper, a storyteller's finish)"| CARD
  CARD -->|"story id (local stories)"| ST
  CARD -->|"PR#: asked of GitHub by number"| GA
  GA -->|"live PR facts"| VIEW
  ST -->|"reviewed, unread, approved"| VIEW
  CARD -->|"links + state"| VIEW
```

An arrow marked "once" is written onto the card the first time someone learns the fact, and a "live" one is read fresh on every board build, never stored. The card keeper reads GitHub's answers and the stories, not GitHub itself. A card has no claim: its runs say who works it.

### Migration (nothing is rewritten)

- `bl_` rows: no change; a fold defaults `source` to `backlog` and takes `worktree` from an old claim row. PR, story and session links are learned by the keeper as it sees them.
- `ic_` cards: `once-upon card backfill` appends an `add` (source `agent`, same id, its first run's task as title and note, repo, latest branch, time of its first run) for every `ic_` id on a start row that has no card; the bridge runs it at start. An adopted one already has its `add` and is left as it is. `doctor` warns (Stored cards) while any is missing.
- Runs with no card (the 170 of ADR-27's census and any since): `card backfill --cardless` groups the open ones and those ended within 7 days by `sid:name`, writes one card each and moves the runs to it with the existing `card` event (`agents.jsonl` is not rewritten). It moves runs on the board, so it is by hand, never at start. Older ones are shown nowhere and are left.
- Work, session and agent cards that were only ever rebuilt: no history exists; the keeper makes each from what is live at its first build, so a PR merged hours ago and no longer listed never gets a card.

### Why ADR-27's reasons no longer hold

1. Atomicity: `startRun` (core, which already imports both tiers) writes the card first and the run second. A refused start leaves a `source: agent` card with no run, which is idle, never shown, found again by the next start on that branch (`ensureCard`), and removed by compaction.
2. Incremental reading and growth: `backlogEventsIn` (`tailLog`) reads only the file's new bytes, and `doctor --fix` compacts `backlog.jsonl` by whole cards.
3. Tier: `records/` no longer mints; core writes the card.

## Built, and not built here

Built, one commit each: A (`stored-card`): the record, the filter, `ensureCard` and `link`, `agent start` storing its card, finish from git, `card link`. B (`stored-card-keeper`): compaction, the keeper in shadow, `card backfill`. C1 to C3: the board reads stored cards (agents, sessions, works), and every new card is a `bl_` card. D1: a merged PR lands once on its card. E (`drop-claim`): the claim is gone. F (`key-by-card-id`): the board joins a card to its work, sessions, agents and worktree by the card's id, and a card id is accepted wherever a story id is.

Not built:

- **A session's second no-card start sharing the session's card:** joining the open card on the branch covers every start with a feature branch; a branchless helper or research start still gets a card of its own.
- **`backlog list --implicit`** keeps its name; it lists the `source: agent` cards no one adopted.

## Key by card id (branch F)

Built from the plan's step 10 (Eric's Q9), narrowed by what the code showed: no `card` field on builds, inbox rows or `state/` (a build is keyed by its PR number or `story:<id>`, already stable; stories keep no card id, Eric 11/17). What shipped:

- `Work.card` (`board/src/stages/works.ts`, `assignCards`): each work is put on its stored card once a build, by the facts the card recorded: its PR number, else its story, else its session, else an open card's own `attach` (`findWorkCard` in `ensure.ts`: an open card is taken before a landed one; a bare branch name and a landed card on the same branch match nothing). The keeper writes the card's PR once (also for a PR that already merged, onto an open story card on its branch), and `branchOfWork` falls back to the branch the PR's card recorded while GitHub has not answered for the head.
- `homes.ts` (`cardHomes`, `homeOf`): a stored card's id maps to the work or session card it is shown on. `nestCardAgents`, `keepWorkWorking`, `markLandedWorks`, `ignoreStoriesBeforePark`, `backlogCards` and an agent card of a stored card go through it. A card with no home is on the card its recorded attach names (`cardRiddenOn`), else on none: the `cardOnBranch` fallback (a read-time repo and branch match) is deleted (12/15, Joins F5).
- A session whose runs name a card joins the work with that card's id (`work.card === joined.card`) before the work on the card's stored branch, so a PR head renamed since the card was stored keeps its session (board world 24); two sessions of one card share one session card by the id. A worktree a card stored (`card.worktree`) goes on its card, and in `startedLinks`, whatever branch it is on now.
- `--story <card id>` (`resolveStory`) is the story the card holds, so a question asked against the card lands in the same inbox story and `state/` folder; a card with no story is an error. Approve finishes the parked storyteller of every card that holds the story (`card.story`) as well as those on its branch; `carryApproval` finds the card's story by branch, then by `card.story`.
- The keeper moves `card.story` to the newest local story of the card's branch (`newestLocal`, Eric 11/23): story ids are not stable per branch (a checkout folder's name is in the default id, an explicit `--id` or a renamed branch gives another), so the match is by the card's branch and the stored story stays the fallback when the branch has none. A local story is still found for a work by its branch (`works.ts`), which the keeper keeps in step with the card.
- A local story follows its branch onto the PR (`followPr`, `core/src/orchestration/bridge/follow-pr.ts`, called through the `LocalStories.followPr` hook so `features/review` does not import `features/publishing`): once the branch's open PR carries what the story was told over (`prMatchOf` in `features/review/follow-pr.ts`: the same +/- lines in every file, so a rebase matches; a lockfile is let go only when both sides modify it, any other file, `package.json` included, must match), the chapters are published as the PR's story, `read.json`, the position and the approval (as a `manual` reviewed mark at its time, lapsed or not, under a week old) are carried, and the local story is retired with the `pr` mark. The follow runs before `markedByPr`. A PR with a story of its own, or whose diff differs, is not followed. Accepted risk: a regenerated lockfile may resolve other versions; nothing is carried as viewed, so it reads unviewed on the PR. The keeper then moves `card.story` to the PR story by itself (a work's PR story wins over its local one).

Left on the branch, on purpose: the worktree scanner and GitHub's branch lookups (git and GitHub facts by name), the first-learn lookups of `ensureCard` and the keeper.

## Not changed

Stories, `state/` folders, inbox and builds are keyed as they are; the registry's file, events and the phase table; the Finish button's `finished-agents.json`; the claim events already on disk.

## Options considered

- **A second file `cards.jsonl` for non-backlog cards.** Keeps the human list small, but a card then has two homes and every join this ADR exists to remove comes back (`move`, `drop`, `adopt` across files).
- **Rename `backlog.jsonl` to `cards.jsonl`.** Cleaner name, but a rename is a migration of a live file and of every reader and doc. Not worth it; the name is documented.
- **Store the run list on the card.** Rejected above.
- **Write cards from a board read.** Breaks "a board snapshot never writes". The keeper writes after the build instead.
- **A `card-keeper.json` of the keeper's first run, so only PRs opened after it get a card.** Replaced by the 24 hour window.
- **SQLite** (ADR-25 D3): still not, the warning stands.

## Consequences

- One record per piece of work: `cat` and `jq` on `backlog.jsonl` answer "what is this work" for any card on the board that has work.
- A join by branch name stays only as the keeper's and `ensureCard`'s lookup when a fact is first learned (the board's `assignCards` joins by the facts the card recorded, never by a branch name alone, and `recordFix` looks the open card up by branch at its writer) and as the fallback for a card with no home; the board joins by the card's id, a PR number or a run's `card`.
- `backlog.jsonl` grows faster, so compaction shipped with the keeper.
- A wrong first write (a branch typed into a card by mistake) is read by everything; `card link` and `backlog branch` are the repair, and `doctor` lists the stored ids and runs that have no card.


## How the backlog events fold

The format of each event is `packages/domain/contracts/src/files/backlog-events.ts`; this is what each means once folded (`packages/server-libs/state/src/queues/backlog/`). Events are appended, and only `once-upon compact` rewrites the file (ADR-26). A plain append takes no lock; a find-then-write (`ensureCard`, `attach`, `adopt`) does. Writes go through `BacklogStore`, except compaction and the archive's restore.

- Order: an `add` goes to the bottom; a `move` names a place relative to another item (`before` an id, or an `edge`), never an index, so it folds the same whatever was added or dropped between, and the page shows the order within each repo lane.
- `link`: as in New events above. Its `source` is only ever `backlog` (`backlog adopt` lists a card an agent made), and it keeps the first `merge_noticed_at`.
- `done` lands the card; `merged_at` makes `landed_at` that time (a later `done` can only move it earlier) (a local deploy, or the bridge seeing the card's PR merge: `landing/merged.ts`). An open item can land too.
- `reopen` opens a dropped item again (a new `start` after a drop is still ignored). `undrop` puts back what its latest drop changed (state, hold with its reason and time, someday and the old `dropped_at`); a reopen instead clears the card's attach, story, start, landing, hold and someday.
- `unlink` clears the stored `worktree` when it is still that path (Clean up removed the folder), on a card that is not dropped or landed.
- `edit` carries only the fields that changed; an empty note, repo or story clears it. An open item only; a started one takes the story alone.
- `claim`: retired ("The claim goes", above).
- `hold` pauses a card: out of the board's columns (the On hold column) while its work still counts, and no author starts on it. `on:false` releases it; a done, a drop or a reopen clears it too.
- `research`: see the operating rules below.
- `skip_critic` skips the card's critic by hand: a built card with no passing critic is not held for one (phase row 5). `on:false` clears it; a reopen clears it too.
- `after` makes the card wait for card `other` to land: the board shows it in Agent checks, or On hold once checked, until that card lands, is dropped or is released for review (then only shipping waits, ADR-25). It is read at the time and never written away (`cards/state.ts` `waitsOn`); no `other` clears it.
- `someday` takes an open card nobody is working out of the main list into the Someday section, keeping its place in the order (`on:false` puts it back there). A start, a done, a drop or a reopen clears it: work on the card brings it back.

## Operating rules moved from AGENTS.md (11/30)

These describe what the CLI and the bridge do with cards. AGENTS.md keeps only what an agent decides.

- Every card is a row in `backlog.jsonl` whatever made it (ADR-29): `source` says what (`backlog`, `agent`, `session`, `pr`, `story`) and only `backlog` cards are listed; the rest show through the runs, PR, story or session that names them. The bridge's card keeper stores the session, PR and story cards after each board build (a board build itself writes nothing), and `once-upon card link <id> [--pr N] [--story ID] [--branch B] [--worktree PATH]` repairs a wrong or missing fact. A merged PR lands its card once, at GitHub's `merged_at`.
- A card always carries its branch. When a branch is renamed or switched, run `once-upon backlog branch <id> <new-branch>`: the card and its open runs move together, so the board keeps the worktree, story and agent on one card. `agent start --pr N` takes the PR's head branch from gh (a card with no branch gets it too), and a storyteller may start with `--pr N` or `--branch NAME` instead of `--card`. `once-upon doctor` flags a card being worked (started, or with an open run) that has no branch.
- A deploy marks a card done by the commit its agent recorded: finish a card's run with `--commit <sha> --card <id>` (a fix round's new run records its new tip); the recording lands nothing by itself. `deploy-local.sh` first runs `backlog ship-check` (a card released for review under `backlog after` ships only after its base lands or earlier in the same batch; ADR-25's "Released for review"), and after the deploy runs `backlog land`, which prints the cards with work it could not match, to close by hand with `backlog done <id> --sha <sha>`. A repo with no `deploy-local.sh` lands a card whose work has begun (started or named by a run) another way, by its branch: while the board is polled, the bridge asks GitHub for the PR of the card's branch and, when one merged into the repo's default branch (merge, squash or rebase) from the same repo and at or after its work began (the earlier of its start and its first run), marks the card done at the merge commit (`by: merged-pr`). A card with no author run lands that way too, through its `--branch`. A deploy or a merged PR always closes a card it matches: if that was early, `backlog drop <id>` then `backlog reopen <id>` brings it back. `backlog hold <id> [--reason TEXT]` is a pause, not a landing rule: the card leaves the board's columns for the On hold column (a card with a live run stays visible), no author is launched on it, and `backlog unhold <id>` (or a done or drop) ends it.
- Closing a stored card is a person's act: `once-upon card settle` is a dry run that lists each automatic card (agent, session, PR or story) with the rule that would close it and why, and the ones no rule closes. `--write --rule C4,C5,C3,C1,C2,worktree` (rules named, never all by default) closes only those: C4 its recorded PR ended (merged is `done` at GitHub's merge time, closed unmerged a drop), C5 a story card that duplicates a landed card of the same repo, branch and story, C3 its branch is gone or merged (git and one `ls-remote`, every run done, its story approved or no longer on disk), C1 an agent card that is only the record of finished helper or research runs, C2 an agent card no run names. A card closes only when it is not on hold or someday, no run of it is open, its launching session is not live, its last run is a day old and no failed run is unacknowledged; a listed card never closes. A drop is written at the sweep's time (the fact's own time is in the journal), so compaction does not archive it for 30 days. The journal `card-settle.journal.json` is written before the first card is touched; `--undo [--rule R]` writes `undrop` (state, attach, start, hold, someday and the old `dropped_at` exactly as before the drop; a `reopen` wipes them) for each card still dropped at that sweep's time, and leaves a C4 `done`. After a batch, a card a run opened on meanwhile is put back. The `worktree` rule closes no card: on an open card with no open run it writes the `unlink` Clean up writes for a stored worktree path git no longer lists and the disk no longer has, or that is the repo's main checkout (a repo with no known checkout, a failed git list and a folder on disk that git does not list are left alone; the last is reported); a dry run shows it with the other rules, it is not journaled and `--undo` does not take it. Nothing closes a card by itself.
- `backlog.jsonl` also carries `{op:'research', id, on}` (the card is research: no code, its research run's done hand-back lands it) and an optional `outcome` on `done` (kept as `landed_outcome`, the first one wins). Both are additive: an older reader skips the unknown op and ignores the extra key.
- A waiting hand-back of an author records the branch tip on its state event (`heldCommit`), only when it is above both the run's start tip and the default branch's tip; it is not a landed commit (`recordedTips` reads finishes only). A finish with nothing typed and no branch movement records it. Plan and review hand-backs hold nothing; any later state clears it.
- The card keeper (`packages/server-libs/core/src/features/cards/card-keeper.ts`) runs on every board build, about every 2 s while a page polls, so it stays cheap and quiet: it reads the cards once, lock-free, and takes the backlog lock (inside `ensureCard`) only for a card that lacks a fact the build has, so an unchanged build writes nothing and takes no lock (the lock is synchronous: a waiter blocks the bridge). A fact a card already has is never rewritten, so "holds" means the card has some value where the build has one, not the same value. It makes at most `MAX_WRITES` attempts a build; a card whose write failed is left alone for `RETRY_MS`, and each such failure is logged once. New work on a branch whose card is another PR's, or a PR seen merged or closed, is a new card: the old card is passed over, not joined. Stamping a merge's first-seen time and dropping a doubled card are separate writes, outside `MAX_WRITES`.

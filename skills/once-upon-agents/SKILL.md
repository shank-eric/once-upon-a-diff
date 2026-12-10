---
name: once-upon-agents
description: "Rules for launching a background agent or subagent for repo work, and for running a heavy command (a full test suite, whole-repo typecheck or lint, a browser run), in a repo that uses once-upon. Use before an Agent call or a heavy command, from any session that is not the editor."
---

# Launching agents and running heavy commands

For a session that is not running `/once-upon-editor` (that skill runs a whole build queue and covers all of this). `once-upon` is the linked command from `scripts/install-cli.sh`; where the shell is not on Node 24, put `fnm exec --using=24` in front of it. README "Running a build queue" has the detail behind each line.

## Launching an agent

1. Prefer `once-upon dispatch <card> --role author|fixer|critic|storyteller|helper`. It registers the run on its card and prints the Agent call's arguments and a brief that already has the beat, heavy and handback lines. Make that one Agent call just after it, so the agent's first beat finds its run.
2. A run for a branch that has a card names it: `--card <id>` (`once-upon backlog list` finds it). A fixer or critic with only `--branch` joins the branch's open card and the start prints `joined <card>`; with several open cards it is refused until `--card` names one. A fix round or a rebase is a fresh `--role fixer --card <card>` once the author has handed back, never a second commit and never a resumed author.
3. A research card (read-only, no code: the answer is a findings file): `once-upon backlog add "TITLE" --research` (or `backlog research ID`), then `once-upon dispatch CARD --role research --task "<question>" --out PATH` (it marks the card itself). The run's `handback NAME --sid <sid8> --outcome "<findings file and answer>"` lands the card (Done, the outcome kept on it): no critic, story or deploy. Failed or stopped leaves it open. A research card takes no author, fixer or critic.
4. No card, a lookup only: `once-upon agent start <name> --role helper|research --task "<task>" --sid <sid8>`. Never type ledger lines; the CLI writes them. Never `git stash` in a repo with parallel worktrees.
4. A brief you write by hand names the agent (a short kebab-case `name`, also in the Agent call's description), registers it just before launching, runs in the background, and tells the agent to:
   - post milestone beats (optional: the `auto-beat.sh` hook posts a progress line for every subagent) with `fnm exec --using=24 once-upon beat <name> <N>/<M> <step> "<few words>"` (plain `once-upon beat` where the shell is on Node 24), where M is the agent's own step count and the last beat is M/M. A failing beat means Node 24 was not found: the agent tells the launching session.
   - run heavy commands through the lock (below).
   - end with `once-upon handback <name> --sid <sid8> --outcome "<one line>"`, or the same with `--state waiting --outcome "<question>"` when it needs a decision. A critic finishes with `--findings N` (0 if none). An author hands back as soon as its commit is in, even while its story waits for review. `handback` records the branch tip, branch and card. A `--state waiting` hand-back from an author also holds its branch tip when the branch has a commit of its own; the board shows the card 'built' in Waiting, and a Finish (board or `handback`) records that commit so a deploy can land the card.
5. The optional `auto-beat.sh` (PostToolUse and SubagentStart) and `auto-finish-run.sh` (SubagentStop) hooks (`once-upon install-hooks` prints the settings block) give every subagent a progress line and, when nobody registered it, a ledger row, so a brief needs no beat lines; a milestone beat still sets the N/M.

## Big builds plan first

A new feature, work across more than one package, auth or token handling, shared contracts or schemas, or more than about a day of work: `dispatch <card> --role author --plan` writes its plan to its notes file, posts beat 2 and hands back with `--plan`. Check the plan against the code, then finish the planner and start a fresh author with `--role author --from-notes <notes file>`; never resume the planner. A plan that departs from something the user decided goes to the user first. A follow-up on a checked plan, a small fix or a bump skips this.

## Heavy commands

Parallel full runs from several repos have exhausted the machine's memory, so heavy commands take turns through one lock, in every repo, whether an agent or you runs them: `ONCE_UPON_PATH="$PATH" fnm exec --using=24 once-upon heavy <name> <command>` (plain `once-upon heavy <name> <command>` on Node 24), with `run_in_background: true`, then wait for the completion notice. Heavy means a full test suite, a browser or Cypress run, a whole-repo typecheck or lint and a deploy gate. A targeted test file, `format:check` and a lint of the changed files run bare. The repo's AGENTS.md or editor profile may list more.

## Review before a story

- Each branch: the author makes one commit with a targeted check. A fresh Opus critic runs (`dispatch <card> --role critic`: read-only, `base...HEAD` plus the card's intent rather than your conclusions, never a code-review skill; findings with `file:line`, failure and confidence go to the reviews folder, `--out PATH` names the file). You check each finding against the code. A fresh fixer (`dispatch <card> --role fixer --findings-from <the checked findings file> --check ...`, `--task`: findings to skip and why) fixes the clear bugs in one round, amending the one commit. When the repo builds stories, the storyteller runs after the fix round, on the final head, so the story shows only the final code. Each judgment call you did not fix goes on the story as a chapter comment starting "Agent review:" (`once-upon comment --story <id> --chapter <N> --path <file> --line <L> --body-file <f>`, after the story is built), and say how many findings you dropped and why. When every finding is fixed or on the story that way and no fixer round is coming, run `once-upon agent left <critic> --sid <sid8>`: the card leaves Agent checks for Ready for your review (a fixer round or a new critic makes the mark moot).
- Every fix round is a registered run: `dispatch --role fixer`, or, when you fix it yourself, `once-upon agent start --self --role fixer --card <id>` before and `once-upon agent finish --self --commit <sha>` after (role fixer, not author: a fixer run's commit or same-subjects rebase carries the story's approval, an author's carries nothing). Otherwise the card stays in Agent checks.
- A fixer is only for review findings or a fix the user asked for. New work on a reviewed or approved branch is an author run, and its story goes back for review. Commits on a branch the user already pushed (a PR open) are round 2 of the same card, fixes by `dispatch <card> --role fixer`: critic and storyteller dispatches take `origin/<branch>` as base (pass `--base <sha>` when the `round 2` line `dispatch` prints shows a stale ref).

## Agent types, effort and checks

- Launch each role as the `subagent_type` the `AGENT-CALL` line names: `once-upon-author` (authors and fixers), `once-upon-critic`, `once-upon-storyteller`, `once-upon-helper` (plan checks, read-only checks, chapter writers). A missing type launches as `general-purpose` at the same effort, never an error: pass `--general`, so the brief carries the standing rules that type lacks. Pass effort on every Agent call, the printed one. Defaults: Sonnet high, critics Opus high, helpers Sonnet medium.
- `--check` is a failing test or repro plus the touched workspace's typecheck, never a whole-repo test, typecheck or lint unless the diff touches shared layers (the brief's gate line says): the deploy gate is the only place the full suite runs.
- A visual change is looked at, not just tested: `dispatch` adds the screenshot step to an author's or fixer's brief when the card names UI work (or `--look`); the author lists the PNG paths and the critic Reads them.

## Hand-backs and failures

- Uncommitted changes left by an author (docs work included): commit them or send a fixer. A capped author (about 100 tool calls) hands back `--state waiting` with notes: finish it (`once-upon handback <name> --outcome "capped; notes hold the rest"`) and start a fresh author from the notes. Its waiting hand-back already holds the commit; finishing it records that commit, so the card can land without a re-typed `--commit`.
- The Agent launch failed after `dispatch`: `once-upon handback <name> --state failed --sid <sid8>`. A failed run holding a card: `once-upon agent ack <name>`. A renamed branch: `once-upon backlog branch <card> <new-branch>`.

## Story review and the end of a card

- A story link handed to the user comes from `once-upon page --story ID --no-open --with-key` (the full URL with its `#key`): it may go in chat and in reports, because a keyless link does not open for the user. Never print the token, `once-upon token` output or a whole config.json.
- A story parked for review with no listener running: start `once-upon wait --story <id>` in the background. A fix request goes to a fresh fixer (`fix-<branch>`) with the note's `path:line` and text, then you tell the story again: if the user has read some of it, file `once-upon update --story <id>` first and the storyteller takes the request ("Since you read it" chapter); re-tell fully only for a rebase onto a moved main with conflicts, a rework the user asks for, or a story with no reads.
- After story approval, ship the way the repo says. `once-upon repo settings <repo> --json`: `deploy` `pr` (or a profile that says `none`) means the card ends at approval (say in one line that it is ready for its PR). Otherwise run the deploy line from the repo's profile (the first of `~/.once-upon/editor/<repo>.md` and `skills/once-upon-editor/repos/<repo>.md`) yourself through `once-upon deploy`, never through an agent. On failure, launch one fresh read-only helper to diagnose from the log. The profile owns the deploy commands.

## Fresh agent or resume

- Any round that changes code (a fix, a rebase, new work on a branch) is a fresh agent through `dispatch`. A helper or research agent continuing the same investigation may be resumed, while its context is under about 100k, by registering again under its own name with `once-upon agent start <name> --resume` (a new run on the same card, no `--task`; never a new name for the same thread, which makes a new card). Otherwise SendMessage is only for a one-line answer to a running or waiting agent with a small context (about 100k or less), never to start a round.

#!/bin/bash
# PreToolUse hook for the Agent tool: stops a launch whose brief doesn't tell the agent to post progress beats with
# `once-upon beat`, so every subagent shows its N/M progress, and one whose agent name (the name in its
# `once-upon beat <name> <N>/<M>` line; prose that mentions the command first is skipped, and any one open name passes)
# has no open run in the registry, so every agent is registered with `once-upon dispatch` or `once-upon agent start`
# before it launches. A brief can opt out of both by containing "no-beats". The registry is read with
# `once-upon agent list --json` (on Node 24, or through fnm); when it can't be read, the launch is allowed and
# stderr says so. Needs python3.
# Add it to settings.json:
#   "hooks": { "PreToolUse": [ { "matcher": "Agent", "hooks": [ { "type": "command", "command": "/path/to/once-upon-a-diff/extras/hooks/require-beats.sh" } ] } ] }

prompt=$(/usr/bin/python3 -c 'import json, sys; print(json.load(sys.stdin).get("tool_input", {}).get("prompt", ""))')

if [[ "$prompt" == *no-beats* ]]; then
  exit 0
fi

if [[ "$prompt" != *"once-upon beat"* ]]; then
  echo "Agent brief is missing progress beats. Add: post beats with fnm exec --using=24 once-upon beat <tag> <N>/<M> <step> \"<few words>\" (plain once-upon beat where the shell is on Node 24), where M is the step count from the agent's plan (default 6: 1 read, 2 plan, 3 code, 4 tests, 5 green, 6 done) and the last beat is M/M, with <tag> also in the description. A failing beat means Node 24 was not found: tell the launching session. Or put no-beats in the brief to skip." >&2
  exit 2
fi

names=$(printf '%s' "$prompt" | /usr/bin/python3 -c 'import re, sys; print("\n".join(re.findall(r"once-upon beat\s+([A-Za-z0-9][A-Za-z0-9._-]*)\s+(?:\d+|<N>)/", sys.stdin.read())))')
name=${names%%$'\n'*}
# No name followed by a step: a placeholder (<tag>) or prose, so nothing to check.
[ -n "$name" ] || exit 0

if command -v once-upon >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" -ge 24 ] 2>/dev/null; then
  runs=$(once-upon agent list --json 2>/dev/null)
elif command -v fnm >/dev/null 2>&1; then
  runs=$(fnm exec --using=24 once-upon agent list --json 2>/dev/null)
fi
open=$(printf '%s' "$runs" | ONCE_UPON_HOOK_NAMES="$names" /usr/bin/python3 -c '
import json, os, sys
try:
    names = os.environ["ONCE_UPON_HOOK_NAMES"].split("\n")
    print("yes" if any(run.get("name") in names for run in json.load(sys.stdin)) else "no")
except Exception:
    print("unread")
' 2>/dev/null)

if [ "$open" = "unread" ] || [ -z "$open" ]; then
  echo "require-beats: could not read the agent registry (once-upon agent list --json), so the launch of $name is allowed unchecked." >&2
  exit 0
fi
if [ "$open" = "no" ]; then
  echo "Agent $name has no open run in the registry. Register it first with once-upon dispatch <card> --role <role> (prints the Agent call and brief) or once-upon agent start $name ..., then launch; its first beat needs the run. Or put no-beats in the brief to skip." >&2
  exit 2
fi
exit 0

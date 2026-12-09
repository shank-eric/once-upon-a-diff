#!/bin/bash
# PostToolUse and SubagentStart hook: every subagent gets a progress line (and, when nobody registered it, a ledger row) without
# its brief asking for beats. PostToolUse: one line per agent per 20 s (`once-upon agent auto-beat`: "<name> N/M <step>: <what the
# tool did>", the open run's N/M and step else 1/1 working; a progress-file line only, no event, so a milestone `once-upon beat` is
# never overwritten). SubagentStart: opens the row. A call from the main session (no agent_id) and a call that is itself a
# `once-upon beat` or `handback` do nothing. The note is a few words (a Bash description, a file's name, a pattern, a host or the
# tool's name), never a command or file contents. Add it to settings.json for both events (`once-upon install-hooks` prints the block):
#   "hooks": { "PostToolUse": [ { "hooks": [ { "type": "command", "command": "/path/to/once-upon-a-diff/extras/hooks/auto-beat.sh" } ] } ],
#              "SubagentStart": [ { "hooks": [ { "type": "command", "command": "/path/to/once-upon-a-diff/extras/hooks/auto-beat.sh" } ] } ] }
# The throttle runs here, before node starts: a stamp file <home>/spool/auto-beat/<agent_id> younger than AUTO_BEAT_SECONDS (20)
# skips the call. Prints nothing, always exits 0, does nothing when <home> ($ONCE_UPON_HOME or ~/.once-upon) doesn't exist.
# Needs python3 and once-upon (on Node 24, or through fnm).
home="${ONCE_UPON_HOME:-$HOME/.once-upon}"
[ -d "$home" ] || exit 0
input="$(cat)"

# AUTO_BEAT_LOG=1 appends each subagent event's identifying fields (never tool input) to <home>/logs/auto-beat-payload.log, to confirm what a live hook sends.
if [ -n "$AUTO_BEAT_LOG" ]; then
  mkdir -p "$home/logs" 2>/dev/null
  /usr/bin/python3 -c '
import json, sys
try:
    e = json.load(sys.stdin)
    print(json.dumps({k: e.get(k) for k in ("hook_event_name", "agent_id", "agent_type", "session_id", "transcript_path", "agent_transcript_path", "tool_name")}))
except Exception:
    pass
' >>"$home/logs/auto-beat-payload.log" 2>/dev/null <<<"$input"
fi

fields=$(ONCE_UPON_HOOK_HOME="$home" AUTO_BEAT_SECONDS="${AUTO_BEAT_SECONDS:-20}" /usr/bin/python3 -c '
import json, os, sys, time
from urllib.parse import urlparse
try:
    event = json.load(sys.stdin)
    agent = event.get("agent_id")
    if not agent or not isinstance(agent, str) or "/" in agent:
        raise SystemExit
    start = event.get("hook_event_name") == "SubagentStart"
    transcript = event.get("agent_transcript_path")
    if not transcript:
        parent = event.get("transcript_path") or ""
        transcript = parent[: -len(".jsonl")] + "/subagents/agent-" + agent + ".jsonl" if parent.endswith(".jsonl") else ""
    if not transcript:
        raise SystemExit
    tool, detail = "", ""
    if not start:
        tool = event.get("tool_name") or ""
        data = event.get("tool_input") or {}
        command = data.get("command") or ""
        if "once-upon beat" in command or "once-upon handback" in command or "once-upon agent finish" in command:
            raise SystemExit
        stamps = os.environ["ONCE_UPON_HOOK_HOME"] + "/spool/auto-beat"
        os.makedirs(stamps, exist_ok=True)
        stamp = stamps + "/" + agent
        try:
            if time.time() - os.path.getmtime(stamp) < float(os.environ["AUTO_BEAT_SECONDS"]):
                raise SystemExit
        except OSError:
            pass
        open(stamp, "w").close()
        if tool == "Bash":
            detail = data.get("description") or ""
        elif data.get("file_path"):
            detail = os.path.basename(data["file_path"])
        elif data.get("pattern"):
            detail = data["pattern"]
        elif data.get("url"):
            detail = urlparse(data["url"]).netloc
    one = lambda text: " ".join(str(text).split())[:120]
    print(transcript)
    print(event.get("session_id") or "")
    print(one(event.get("agent_type") or ""))
    print(one(tool))
    print(one(detail))
except SystemExit:
    raise
except Exception:
    pass
' 2>/dev/null <<<"$input")
transcript="$(printf '%s\n' "$fields" | sed -n 1p)"
[ -n "$transcript" ] || exit 0
session="$(printf '%s\n' "$fields" | sed -n 2p)"
type="$(printf '%s\n' "$fields" | sed -n 3p)"
tool="$(printf '%s\n' "$fields" | sed -n 4p)"
detail="$(printf '%s\n' "$fields" | sed -n 5p)"

args=(agent auto-beat --claude-pid "$PPID" --transcript "$transcript" --session "$session" --type "$type" --tool "$tool" --detail "$detail")
if command -v once-upon >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" -ge 24 ] 2>/dev/null; then
  once-upon "${args[@]}" >/dev/null 2>&1
elif command -v fnm >/dev/null 2>&1; then
  fnm exec --using=24 once-upon "${args[@]}" >/dev/null 2>&1
fi
exit 0

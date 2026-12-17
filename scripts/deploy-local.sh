#!/usr/bin/env bash
# Local deploy for Once Upon a Diff. Never pushes. After a deploy it removes the worktree of each landed branch (under
# ../once-upon-a-diff-worktrees) when that branch is now an ancestor of main. Batch mode, which cherry-picks, also deletes
# each fully picked local branch (git cherry shows only '-') and logs its tip sha in the ledger line for restoring.
#
#   scripts/deploy-local.sh [--yes] --batch <base> <sha>...  cherry-pick deploy with gates (the default deploy)
#   scripts/deploy-local.sh --yes <branch-or-sha>            fast-forward deploy, no gates (only when the user says so)
#   scripts/deploy-local.sh --rollback <sha>
#
# Fast-forward mode refuses unless the target descends from the main checkout's live HEAD and the checkout is clean.
# It fast-forwards main to the target, installs, builds, respawns the bridge (through launchd when `once-upon install-launch-agent`
# put the bridge under it, else by killing and respawning it: scripts/lib/respawn-bridge.sh) and verifies. It runs no gates,
# and authors leave the full suite to the deploy gate, so use it only on the user's say-so. Without --yes it only prints the plan.
# Batch mode cherry-picks the shas onto <base> in ONE reusable worktree (../once-upon-a-diff-worktrees/deploy, reset
# to the base each time), runs every gate and prints the plan. Re-running with the same arguments and --yes reuses
# that worktree and skips the gates when the tip is unchanged.
set -euo pipefail

MAIN="${OU_MAIN:-$HOME/Development/SideProjects/once-upon-a-diff}"
PORT=4823
MAIN_NOTE=""
KNOWN_EDIT="skills/once-upon/SKILL.md"
# The bridge also writes its own timestamped lines here; the hand deploys appended stdout to the same file.
BRIDGE_LOG="$HOME/.once-upon/bridge.log"

# shellcheck source=lib/worktree-cleanup.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/worktree-cleanup.sh"
# shellcheck source=lib/read-token.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/read-token.sh"
# shellcheck source=lib/move-local-main.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/move-local-main.sh"
# shellcheck source=lib/respawn-bridge.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/respawn-bridge.sh"

die() { echo "deploy-local: $*" >&2; exit 1; }
say() { echo "deploy-local: $*"; }

usage() {
  echo "usage: scripts/deploy-local.sh --yes <branch-or-sha>" >&2
  echo "       scripts/deploy-local.sh [--yes] --batch <base> <sha>..." >&2
  echo "       scripts/deploy-local.sh --rollback <sha>" >&2
  exit 2
}

YES=0
BATCH=0
ROLLBACK=""
ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) YES=1 ;;
    --batch) BATCH=1 ;;
    --rollback)
      [ $# -ge 2 ] || usage
      ROLLBACK="$2"
      shift
      ;;
    -h | --help) usage ;;
    --*)
      echo "deploy-local: unknown flag $1" >&2
      usage
      ;;
    *) ARGS+=("$1") ;;
  esac
  shift
done

# Quiet runner: show output only when the command fails.
quiet() {
  local label="$1" out
  shift
  out="$(mktemp)"
  if "$@" >"$out" 2>&1; then
    say "ok: $label"
    rm -f "$out"
  else
    echo "---- $label failed ----" >&2
    tail -n 80 "$out" >&2
    rm -f "$out"
    die "$label failed"
  fi
}

# Uncommitted paths in the main checkout other than the known edit (empty output means clean enough).
main_dirt() {
  git -C "$MAIN" status --porcelain | grep -v -E "^( M|UU|AA|MM) $KNOWN_EDIT\$" || true
}

check_main_clean() {
  local other
  other="$(main_dirt)"
  [ -z "$other" ] || die "main checkout has uncommitted changes besides $KNOWN_EDIT:
$other"
}

# Carry the known edit across a checkout switch with no stash, which every worktree shares:
# carry_save writes its diff to a patch file and reverts it to HEAD; carry_restore applies the patch back.
EDIT_PATCH=""
carry_save() {
  EDIT_PATCH=""
  [ -n "$(git -C "$MAIN" status --porcelain -- "$KNOWN_EDIT")" ] || return 0
  local patch dir="${ONCE_UPON_HOME:-$HOME/.once-upon}/deploy-carry"
  mkdir -p "$dir" || { echo "deploy-local: could not save $KNOWN_EDIT" >&2; return 1; }
  patch="$(mktemp "$dir/$(date +%Y%m%dT%H%M%S).XXXXXX")" || { echo "deploy-local: could not save $KNOWN_EDIT" >&2; return 1; }
  git -C "$MAIN" diff --binary HEAD -- "$KNOWN_EDIT" > "$patch" || { echo "deploy-local: could not save $KNOWN_EDIT" >&2; return 1; }
  git -C "$MAIN" checkout -q HEAD -- "$KNOWN_EDIT" || { echo "deploy-local: could not revert $KNOWN_EDIT" >&2; return 1; }
  EDIT_PATCH="$patch"
}

# Apply the saved edit. A conflict leaves the working tree clean and the patch file in place, with a message.
carry_restore() {
  [ -n "$EDIT_PATCH" ] || return 0
  if git -C "$MAIN" apply "$EDIT_PATCH"; then
    rm -f "$EDIT_PATCH"
    EDIT_PATCH=""
    return 0
  fi
  say "your edit to $KNOWN_EDIT conflicted with the new checkout. It is saved as a patch: $EDIT_PATCH (apply it by hand: git apply --3way $EDIT_PATCH). --rollback still works."
  return 1
}

# Switch the main checkout (detached) to $1, carrying the known edit as a patch.
# With force ($2 = force), a conflicted or stuck $KNOWN_EDIT is discarded from the working tree. A patch file keeps it.
# Without force a failure returns 1 (never exits), so callers can fall back: `switch_main X || switch_main X force`.
switch_main() {
  local sha="$1" force="${2:-}" other
  other="$(main_dirt)"
  if [ -n "$other" ]; then
    echo "deploy-local: main checkout has uncommitted changes besides $KNOWN_EDIT:
$other" >&2
    return 1
  fi
  if [ "$force" = force ]; then
    carry_save || true
    git -C "$MAIN" switch -q --detach --discard-changes "$sha" || die "could not force-switch main checkout to $sha${EDIT_PATCH:+. Your edit to $KNOWN_EDIT is saved in this patch file: $EDIT_PATCH}"
    say "main checkout force-switched to $(git -C "$MAIN" rev-parse --short HEAD)"
    [ -z "$EDIT_PATCH" ] || say "if $KNOWN_EDIT was conflicted, your edit is in this patch file: $EDIT_PATCH"
    return 0
  fi
  if [ -n "$(git -C "$MAIN" ls-files -u -- "$KNOWN_EDIT")" ]; then
    echo "deploy-local: $KNOWN_EDIT is conflicted in the main checkout" >&2
    return 1
  fi
  carry_save || return 1
  if ! git -C "$MAIN" switch -q --detach "$sha"; then
    carry_restore || true
    echo "deploy-local: could not switch main checkout to $sha" >&2
    return 1
  fi
  carry_restore || return 0
  say "main checkout detached at $(git -C "$MAIN" rev-parse --short HEAD)"
}

# Fast-forward mode: keep the main checkout on branch main and merge --ff-only $1 into it, carrying the known edit.
ff_main() {
  local sha="$1" cur
  check_main_clean
  cur="$(git -C "$MAIN" symbolic-ref -q --short HEAD || true)"
  if [ "$cur" != main ]; then
    git -C "$MAIN" merge-base --is-ancestor main HEAD || die "local main is not an ancestor of the live HEAD, so switching to it is unsafe. Fix it by hand."
  fi
  carry_save || die "could not save $KNOWN_EDIT"
  if [ "$cur" != main ]; then
    git -C "$MAIN" switch -q main || { carry_restore || true; die "could not switch the main checkout to branch main (is it checked out in another worktree?)"; }
  fi
  if ! git -C "$MAIN" merge -q --ff-only "$sha"; then
    carry_restore || true
    die "fast-forward of main to $sha failed"
  fi
  carry_restore || true
  say "main fast-forwarded to $(git -C "$MAIN" rev-parse --short HEAD) on branch main"
}

# Put the main checkout back on branch main at $1 (recovery for fast-forward mode).
restore_main() {
  local sha="$1"
  if [ "$(git -C "$MAIN" symbolic-ref -q --short HEAD || true)" != main ]; then
    git -C "$MAIN" switch -q main || return 1
  fi
  git -C "$MAIN" reset -q --keep "$sha" || git -C "$MAIN" reset -q --hard "$sha"
}

# The vendored files' folder in MAIN.
vendor_dir() {
  if [ -d "$MAIN/packages/client-libs/ui-kit/vendor" ]; then
    echo "$MAIN/packages/client-libs/ui-kit/vendor"
  else
    echo "$MAIN/packages/client/web/public/vendor"
  fi
}

# A busy bridge (applying kicks under load) can stall one request for 10+ s: retry each asset curl a few times, at most about 50 s per URL.
vcurl() { curl -s --max-time 10 --retry 3 --retry-delay 2 --retry-all-errors --retry-max-time 50 "$@"; }

verify_live() {
  local code type f name want got tok tmp base="http://127.0.0.1:$PORT"
  # /api/board wants the bridge token. It goes to curl on stdin (-K -), so it is never in argv, output or logs.
  tok="$(read_token)" || tok=""
  [ -n "$tok" ] || die "no token in ${ONCE_UPON_HOME:-$HOME/.once-upon}/token for the /api/board check"
  curl -s --max-time 10 -o /dev/null "$base/" || die "port $PORT does not answer"
  # The first /api/board call starts the worktree scanner and can take about a minute.
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$tok" | curl -s -K - --max-time 180 -o /dev/null -w '%{http_code}' "$base/api/board")"
  [ "$code" = 200 ] || die "/api/board returned $code"
  code="$(vcurl -o /dev/null -w '%{http_code}' "$base/assets/preact.mjs")" || die "$base/assets/preact.mjs timed out after retries"
  [ "$code" = 200 ] || die "/assets/preact.mjs returned $code"
  type="$(vcurl -o /dev/null -w '%{content_type}' "$base/assets/preact.mjs")" || die "$base/assets/preact.mjs timed out after retries"
  case "$type" in text/javascript*) ;; *) die "/assets/preact.mjs content-type is '$type'" ;; esac
  code="$(vcurl -o /dev/null -w '%{http_code}' "$base/assets/terms/patterns.ts")" || die "$base/assets/terms/patterns.ts timed out after retries"
  [ "$code" = 200 ] || die "/assets/terms/patterns.ts returned $code"
  SERVED_N=0
  for f in "$(vendor_dir)"/*.sha256; do
    [ -e "$f" ] || continue
    SERVED_N=$((SERVED_N + 1))
    name="$(basename "$f" .sha256)"
    want="$(awk '{print $1}' "$f")"
    # -o rewrites the file on each retry, so a partial body never reaches the hash.
    tmp="$(mktemp)" || die "mktemp failed"
    if ! vcurl -o "$tmp" "$base/assets/$name"; then rm -f "$tmp"; die "$base/assets/$name timed out after retries"; fi
    got="$(shasum -a 256 <"$tmp" | awk '{print $1}')"
    rm -f "$tmp"
    [ "$want" = "$got" ] || die "served /assets/$name hashes $got, vendored says $want"
  done
  [ "$SERVED_N" -gt 0 ] || die "no vendor .sha256 files found in $(vendor_dir), nothing to verify"
  (cd "$(bridge_dir)" && node bin/once-upon.mjs backlog list >/dev/null) || die "backlog list failed"
  say "verified: $PORT answers, /api/board 200, /assets/preact.mjs 200 $type, $SERVED_N served vendor file(s) match their sha256, backlog list ok"
}

rebuild_main() {
  quiet "yarn install (main)" bash -c "cd '$MAIN' && yarn install --immutable"
  quiet "build (main)" bash -c "cd '$MAIN' && yarn build"
}

if [ -n "$ROLLBACK" ]; then
  [ ${#ARGS[@]} -eq 0 ] || usage
  git -C "$MAIN" rev-parse --verify -q "$ROLLBACK^{commit}" >/dev/null || die "unknown sha $ROLLBACK"
  say "rolling back main checkout to $ROLLBACK"
  # Rollback goes through even when the SKILL.md edit conflicted earlier.
  switch_main "$ROLLBACK" force
  rebuild_main
  respawn_bridge
  verify_live
  say "rolled back. Local main was not moved."
  echo "ledger: rollback to $ROLLBACK at $(TZ=America/New_York date '+%-I:%M %p ET, %-m/%-d'), bridge pid $BRIDGE_PID"
  exit 0
fi

PREV="$(git -C "$MAIN" rev-parse HEAD)"
PREVS="$(git -C "$MAIN" rev-parse --short "$PREV")"
STARTED_ON="$(git -C "$MAIN" branch --show-current)"
ROLLBACK_CMD="scripts/deploy-local.sh --rollback $PREV"

# Switch main to $TIP, rebuild, respawn and verify. Once main is switched, any failure puts the previous sha back.
SWITCHED=0
recover() {
  local rc=$?
  trap - EXIT
  if [ "$SWITCHED" = 1 ] && [ "$rc" -ne 0 ]; then
    echo "deploy-local: FAILED after switching main (exit $rc). Putting $PREVS back." >&2
    (
      if [ "$BATCH" = 1 ]; then
        switch_main "$PREV" || switch_main "$PREV" force || exit 1
        back_on_main "$PREV" "$STARTED_ON"
      else
        restore_main "$PREV" || switch_main "$PREV" force || exit 1
      fi
      rebuild_main
      respawn_bridge
    ) || echo "deploy-local: automatic recovery failed." >&2
    echo "deploy-local: previous sha: $PREV" >&2
    echo "deploy-local: roll back by hand with: $ROLLBACK_CMD" >&2
  fi
  exit "$rc"
}

# Record the deployed work's backlog items as landed (no PR ever merges them, and the stack branches get pruned).
# A card is matched by the commit its agent recorded (agent finish --commit), never by a branch name: `backlog land` marks
# done the cards whose commit is in the deployed range, as the commit, as a picked sha (batch) or as the same patch.
# Fast-forward: $PREV..$TIP. Batch: $BASE..$TIP, with the picked shas. A card it could not match is printed, to close by
# hand with `backlog done ID`. Also lists LANDED_BRANCHES (local branches whose tip is in the deploy) for the worktree
# cleanup, which judges each by patch itself. A failure here only prints a line, the deploy is already live.
mark_landed() {
  local name tip from
  LANDED_BRANCHES=()
  while read -r name tip; do
    case "$name" in main | master) continue ;; esac
    if [ "$BATCH" = 1 ]; then
      case " ${SHAS[*]} " in *" $tip "*) ;; *) continue ;; esac
    elif git -C "$MAIN" merge-base --is-ancestor "$tip" "$TIP" && ! git -C "$MAIN" merge-base --is-ancestor "$tip" "$PREV"; then
      :
    else
      continue
    fi
    LANDED_BRANCHES+=("$name")
  done < <(git -C "$MAIN" for-each-ref --format='%(refname:lstrip=2) %(objectname)' refs/heads 2>/dev/null) || true
  if [ "$BATCH" = 1 ]; then from="$BASE"; else from="$PREV"; fi
  (cd "$(bridge_dir)" && node bin/once-upon.mjs backlog land ${SHAS[@]+"${SHAS[@]}"} --from "$from" --to "$TIP" --by deploy-local </dev/null) || say "could not mark backlog items as done"
}

# After the landed cards are closed (mark_landed), so their runs are judged as closed: shrink the append-only logs. Never gates a deploy.
compact_logs() {
  (cd "$(bridge_dir)" && node bin/once-upon.mjs compact </dev/null) || say "could not compact the logs"
}

go_live() {
  trap recover EXIT
  SWITCHED=1
  if [ "$BATCH" = 1 ]; then switch_main "$TIP" || die "could not switch main checkout to $TIP"; else ff_main "$TIP"; fi
  rebuild_main
  respawn_bridge
  verify_live
  SWITCHED=0
  trap - EXIT
  # Batch mode: move the local main branch up when the tip descends from it. Fast-forward mode already did.
  if [ "$BATCH" != 1 ]; then
    say "local main is at $(git -C "$MAIN" rev-parse --short main)"
  else
    move_local_main
  fi
  mark_landed || say "could not mark backlog items as done"
  compact_logs || true
  local b
  DELETED_BRANCHES=()
  for b in ${LANDED_BRANCHES[@]+"${LANDED_BRANCHES[@]}"}; do
    if [ "$BATCH" = 1 ]; then
      # Cherry-picked branches never become ancestors of main: judge them by patch, then drop worktree and branch.
      cleanup_landed_branch "$MAIN" "$MAIN-worktrees" "$b" main || true
      [ -z "$DELETED_BRANCH_NOTE" ] || DELETED_BRANCHES+=("$DELETED_BRANCH_NOTE")
    else
      cleanup_landed_worktree "$MAIN" "$MAIN-worktrees" "$b" main "" || true
    fi
  done
  SHORT="$(git -C "$MAIN" rev-parse --short "$TIP")"
  NOW="$(TZ=America/New_York date '+%-I:%M %p ET, %-m/%-d')"
}

# Refuse a commit whose card waits (`backlog after`) for a base that has not landed and is not earlier in this deploy. The rule is
# `once-upon backlog ship-check` (state/src/queues/backlog/landing/index.ts); a commit no card matches is allowed. Runs before the gates.
# Usage: ship_check FROM SHA... (the commits in shipping order, on top of FROM)
ship_check() {
  local from="$1"
  shift
  (cd "$(bridge_dir)" && node bin/once-upon.mjs backlog ship-check "$@" --from "$from" </dev/null) || die "a card in this deploy waits for a base that has not landed (backlog after): ship the base first, or put its commit before it in the batch"
}

if [ "$BATCH" != 1 ]; then
  # Fast-forward mode
  [ ${#ARGS[@]} -eq 1 ] || usage
  TARGET="${ARGS[0]}"
  TIP="$(git -C "$MAIN" rev-parse --verify -q "$TARGET^{commit}")" || die "unknown branch or sha $TARGET"
  git -C "$MAIN" merge-base --is-ancestor "$PREV" "$TIP" || die "$TARGET ($(git -C "$MAIN" rev-parse --short "$TIP")) does not descend from the live HEAD $PREVS. Rebase it onto $PREVS, or use --batch."
  [ "$TIP" != "$PREV" ] || die "$TARGET is already live at $PREVS"
  check_main_clean
  FF_SHAS=()
  while read -r c; do FF_SHAS+=("$c"); done < <(git -C "$MAIN" rev-list --reverse "$PREV..$TIP")
  ship_check "$PREV" "${FF_SHAS[@]}"
  echo
  echo "Plan"
  echo "  target     $(git -C "$MAIN" rev-parse --short "$TIP")  ($(git -C "$MAIN" log -1 --format=%s "$TIP"))"
  echo "  live now   $PREVS ($PREV)"
  echo "  go live    fast-forward $MAIN to the target, yarn install, build, respawn bridge from $MAIN/packages/server/bridge, verify. No gates."
  echo "  rollback   $ROLLBACK_CMD"
  echo
  if [ "$YES" != 1 ]; then
    say "plan only. Re-run with --yes to go live."
    exit 0
  fi
  go_live
  echo
  echo "Rollback: $ROLLBACK_CMD"
  echo "Ledger:   deploy ff $TARGET: $PREVS -> $SHORT, no gates run here, bridge pid $BRIDGE_PID at $NOW, local main ff, nothing pushed"
  exit 0
fi

# Batch mode
[ ${#ARGS[@]} -ge 2 ] || usage
BASE="${ARGS[0]}"
SHAS=("${ARGS[@]:1}")
WT="$MAIN-worktrees/deploy"

check_main_clean
BASE="$(git -C "$MAIN" rev-parse --verify -q "$BASE^{commit}")" || die "unknown base ${ARGS[0]}"
RESOLVED=()
for s in "${SHAS[@]}"; do
  r="$(git -C "$MAIN" rev-parse --verify -q "$s^{commit}")" || die "unknown sha $s"
  RESOLVED+=("$r")
done
SHAS=("${RESOLVED[@]}")
KEY="$BASE ${SHAS[*]}"
ship_check "$BASE" "${SHAS[@]}"

stamp_of() {
  local dir
  dir="$(git -C "$WT" rev-parse --git-dir)"
  case "$dir" in /*) ;; *) dir="$WT/$dir" ;; esac
  echo "$dir/deploy-gates-ok"
}

REUSED=0
if [ -e "$WT" ]; then
  # A batch whose cherry-pick conflicted stops here with the pick still open: its conflicted index would fail the checks
  # below, and the worktree is ours alone, so the next run closes the pick first.
  if git -C "$WT" rev-parse -q --verify CHERRY_PICK_HEAD >/dev/null; then
    git -C "$WT" cherry-pick --abort
    say "aborted the cherry-pick left in $WT"
  fi
  [ -z "$(git -C "$WT" status --porcelain)" ] || die "worktree $WT has uncommitted changes"
  STAMP="$(stamp_of)"
  # A dry run's result can be reused when this worktree's tip is the one whose gates passed for these arguments.
  if [ -f "$STAMP" ] && [ "$(sed -n 1p "$STAMP")" = "$(git -C "$WT" rev-parse HEAD)" ] && [ "$(sed -n 2p "$STAMP")" = "$KEY" ]; then
    TIP="$(git -C "$WT" rev-parse HEAD)"
    REUSED=1
    say "reusing $WT at $(git -C "$WT" rev-parse --short "$TIP"): gates already passed for this tip"
  fi
fi

if [ "$REUSED" = 0 ]; then
  if [ -e "$WT" ]; then
    rm -f "$(stamp_of)"
    git -C "$WT" checkout -q --detach "$BASE"
    git -C "$WT" reset -q --hard "$BASE"
    # Ignored build output from the last deploy must not leak into these gates.
    rm -rf "$WT"/build "$WT"/packages/*/*/build "$WT"/packages/*/*/dist "$WT"/packages/*/*/.output
  else
    mkdir -p "$MAIN-worktrees"
    git -C "$MAIN" worktree add -q --detach "$WT" "$BASE"
  fi
  # The board leaves out a worktree whose git dir has this marker (HIDDEN_MARKER in the bridge's worktrees.ts).
  : >"$(dirname "$(stamp_of)")/once-upon-hidden"
  say "worktree $WT reset to $(git -C "$WT" rev-parse --short HEAD)"
  for s in "${SHAS[@]}"; do
    if ! out="$(git -C "$WT" cherry-pick "$s" 2>&1)"; then
      echo "deploy-local: cherry-pick of $s failed:" >&2
      echo "$out" | tail -n 6 >&2
      git -C "$WT" status --short | grep -E '^(UU|AA|DU|UD|AU|UA|DD) ' >&2 || true
      die "stopped. Rebase the branch onto $BASE and fix the conflict there, then deploy again: the next run aborts this cherry-pick, so a fix made in $WT is lost. Nothing was deleted and nothing is live."
    fi
    say "picked $s -> $(git -C "$WT" rev-parse --short HEAD)"
  done
  TIP="$(git -C "$WT" rev-parse HEAD)"

  quiet "yarn install" bash -c "cd '$WT' && yarn install --immutable"
  quiet "lint" bash -c "cd '$WT' && RATCHET_BASE=$BASE yarn lint:gate"
  quiet "typecheck" bash -c "cd '$WT' && yarn typecheck"
  quiet "format:check" bash -c "cd '$WT' && yarn format:check"
  quiet "test" bash -c "cd '$WT' && yarn test"
  quiet "build" bash -c "cd '$WT' && yarn build"
  VENDOR_N=0
  for f in "$WT"/packages/client-libs/ui-kit/vendor/*.sha256 "$WT"/packages/client/web/public/vendor/*.sha256; do
    [ -e "$f" ] || continue
    quiet "sha256 $(basename "$f")" bash -c "cd '$(dirname "$f")' && shasum -a 256 -c '$(basename "$f")'"
    VENDOR_N=$((VENDOR_N + 1))
  done
  [ "$VENDOR_N" -gt 0 ] || die "no vendor .sha256 files found in $WT/packages/client-libs/ui-kit/vendor, nothing was checked"
  say "vendor checksums verified: $VENDOR_N"
  printf '%s\n%s\n' "$TIP" "$KEY" >"$(stamp_of)"
fi

echo
echo "Plan"
echo "  worktree   $WT (detached)"
echo "  tip        $(git -C "$WT" rev-parse --short "$TIP")  ($(git -C "$WT" log -1 --format=%s "$TIP"))"
echo "  live now   $PREVS ($PREV)"
echo "  go live    detach $MAIN at the tip, yarn install, build, respawn bridge from $MAIN/packages/server/bridge, verify, fast-forward local main and put the checkout back on branch main"
echo "  rollback   $ROLLBACK_CMD"
echo
if [ "$YES" != 1 ]; then
  say "gates passed. Re-run the same command with --yes to go live (it reuses this worktree and skips the gates)."
  exit 0
fi

go_live
NOTE=""
[ "$REUSED" = 1 ] && NOTE=" (reused worktree)"
[ ${#DELETED_BRANCHES[@]} -eq 0 ] || NOTE="$NOTE, deleted landed branches (restore with git branch <name> <sha>): ${DELETED_BRANCHES[*]}"
echo
echo "Rollback: $ROLLBACK_CMD"
echo "Ledger:   deploy batch: $PREVS -> $SHORT, ${#SHAS[@]} picked, gates green$NOTE, bridge pid $BRIDGE_PID at $NOW, ${MAIN_NOTE:-local main ff}, nothing pushed"

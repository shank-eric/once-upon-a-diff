# shellcheck shell=bash
# Batch deploy, after the main checkout is detached at $TIP: move local main up to $TIP when the tip descends from it, then put the
# checkout back on branch main (same commit, so no file changes). Needs MAIN, TIP and say. A main that cannot move stays as it was.

move_local_main() {
  local old
  if ! git -C "$MAIN" merge-base --is-ancestor main "$TIP"; then
    say "local main is not an ancestor of the tip, left it alone (checkout stays detached)"
    MAIN_NOTE="local main not moved, checkout detached"
    return 0
  fi
  old="$(git -C "$MAIN" rev-parse --short main)"
  if ! git -C "$MAIN" branch -f main "$TIP" 2>/dev/null; then
    say "could not move local main (checked out in a worktree?), left it at $old (checkout stays detached)"
    MAIN_NOTE="local main not moved, checkout detached"
    return 0
  fi
  say "local main $old -> $(git -C "$MAIN" rev-parse --short main)"
  if git -C "$MAIN" switch -q main; then
    say "main checkout is on branch main at $(git -C "$MAIN" rev-parse --short HEAD)"
    MAIN_NOTE="local main ff, checkout on main"
  else
    say "could not switch the main checkout onto branch main, left it detached"
    MAIN_NOTE="local main ff, checkout detached"
  fi
}

# Batch recovery, after the checkout went back to $1 (detached): when the deploy started on branch main ($2 = main) and local main
# still points at $1 (it moves only after verify), end on branch main again. Otherwise stay detached. Needs MAIN and say.
back_on_main() {
  local prev="$1" started_on="$2"
  [ "$started_on" = main ] || return 0
  [ "$(git -C "$MAIN" rev-parse main 2>/dev/null || true)" = "$prev" ] || return 0
  if git -C "$MAIN" switch -q main 2>/dev/null; then
    say "main checkout is back on branch main"
  else
    say "could not switch the main checkout back onto branch main, left it detached"
  fi
}

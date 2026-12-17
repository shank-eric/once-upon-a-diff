#!/usr/bin/env bash
# Runs every package's tests except the bridge and the board (CI runs those in their own jobs), and fails after all have run.
set -u
failed=$(mktemp) || exit 1
yarn workspaces foreach --all --exclude once-upon-a-diff-workspace --exclude once-upon-a-diff --exclude @once-upon-a-diff/board \
  exec sh -c 'yarn run test || echo "$PWD" >> "$0"' "$failed" || echo "yarn workspaces foreach stopped early" >> "$failed"
if [ -s "$failed" ]; then
  echo "Failed packages:" >&2
  sed 's|^|  |' "$failed" >&2
  exit 1
fi

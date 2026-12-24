#!/usr/bin/env bash
# Install bootstrap/skills/ens-* into a skills directory, or check for drift.
# Usage: install.sh [--check] [TARGET_DIR]
#   default TARGET_DIR: /var/lib/paseo/platform/.claude/skills
#   --check: diff -r each repo skill against TARGET_DIR; exit 1 on drift.
set -eu

check=0
if [ "${1:-}" = "--check" ]; then
  check=1
  shift
fi
target="${1:-/var/lib/paseo/platform/.claude/skills}"
src="$(cd "$(dirname "$0")" && pwd)/skills"

rc=0
for d in "$src"/ens-*/; do
  name="$(basename "$d")"
  if [ "$check" = 1 ]; then
    diff -r "$d" "$target/$name" || rc=1
  else
    mkdir -p "$target/$name"
    cp -R "$d". "$target/$name/"
  fi
done
exit "$rc"

#!/usr/bin/env bash
# Runs the core test suites on a full-history checkout of one commit: unit, then e2e and chaos.
# usage: run-suites.sh BUNDLE   (BUNDLE is a git bundle of the commit to test; needs git and node 24)
# README.md, "Before a merge to main", has the command that runs this as a Mac container job.
set -u
[ $# -eq 1 ] && [ -f "$1" ] || { echo "usage: $0 BUNDLE" >&2; exit 2; }
bundle="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
case "$(node --version)" in v24.*) ;; *) echo "$0: node 24 is required" >&2; exit 2 ;; esac

git init -q repo && cd repo || exit 2
git fetch -q "$bundle" HEAD && git checkout -q -B main FETCH_HEAD || exit 2
echo "commit $(git rev-parse HEAD), history $(git rev-list --count HEAD) commits, node $(node --version)"

export ENS_PERF_TESTS=1
rc=0
suite() {
  name=$1
  shift
  echo "== $name"
  for pattern in "$@"; do
    compgen -G "$pattern" >/dev/null || { echo "$name: no test file matches $pattern"; rc=1; }
  done
  # Three test files at a time, which bounds memory on a machine with many cores.
  if ! node --test --test-concurrency=3 "$@" >"../$name.log" 2>&1; then
    rc=1
    if grep -q 'failing tests:' "../$name.log"; then
      sed -n '/failing tests:/,$p' "../$name.log" | head -n 120
    else
      tail -n 40 "../$name.log"
    fi
  fi
  grep -E '^(ℹ|#) (tests|pass|fail|cancelled|skipped|todo) ' "../$name.log"
  grep -qE '^(ℹ|#) pass [1-9]' "../$name.log" || { echo "$name: no test passed"; rc=1; }
}
suite unit "core/test/unit/*.test.ts"
suite e2e-chaos "core/test/e2e/*.test.ts" "core/test/chaos/*.test.ts"

if [ "$rc" = 0 ]; then echo GREEN; else echo RED; fi
exit "$rc"

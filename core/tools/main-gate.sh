#!/usr/bin/env bash
# Refuses a push to main of a commit that has no green suite run.
#   main-gate.sh --run        run the suites for HEAD as a job, and record the run if it is green
#   main-gate.sh REMOTE URL   as a git pre-push hook (ref lines on stdin)
# git config: mainGate.runner   job runner command (default: mac-job)
#             mainGate.exempt   a remote whose main is not checked, such as a backup (repeatable)
# The record is the run's own output, in main-gate/SHA under the git common directory,
# so all worktrees of a clone share it. This catches a missed run, not a forged record.
set -u -o pipefail

records="$(git rev-parse --git-common-dir)/main-gate" || exit 2

# green SHA FILE: FILE is the output of a green run of SHA.
green() {
  [ -f "$2" ] && grep -qx GREEN "$2" && grep -q "^commit $1, " "$2"
}

run() {
  local runner sha rc
  runner=$(git config --get mainGate.runner || echo mac-job)
  d=$(mktemp -d) || return 2 # not local: the trap runs after this function has returned
  trap 'rm -rf "$d"' EXIT
  mkdir "$d/job" || return 2
  git bundle create -q "$d/job/repo.bundle" HEAD || return 2
  sha=$(git bundle list-heads "$d/job/repo.bundle" | cut -d' ' -f1)
  # The script comes from the commit under test, not from the working tree.
  git show "$sha:core/tools/run-suites.sh" >"$d/job/run-suites.sh" || return 2

  "$runner" --route container --kind suite --mem 1900 --put "$d/job" ens-suites -- \
    nix shell nixpkgs#nodejs_24 -c bash run-suites.sh repo.bundle </dev/null 2>&1 | tee "$d/output"
  rc=${PIPESTATUS[0]}

  if [ "$rc" = 0 ] && green "$sha" "$d/output"; then
    mkdir -p "$records" && cp "$d/output" "$records/$sha" || return 2
    echo "main-gate: recorded a green run for $sha"
  else
    echo "main-gate: no green run for $sha (runner exit $rc), nothing recorded" >&2
    [ "$rc" != 0 ] || rc=1
  fi
  return "$rc"
}

hook() {
  local remote=$1 sha ref rc=0
  while read -r _ sha ref _; do
    [ "$ref" = refs/heads/main ] || continue
    git config --get-all mainGate.exempt | grep -qxF -- "$remote" && continue
    green "$sha" "$records/$sha" && continue
    echo "main-gate: push to main refused: no green suite run for $sha." >&2
    echo "main-gate: with that commit checked out, run:  git show HEAD:core/tools/main-gate.sh | bash -s -- --run" >&2
    rc=1
  done
  return "$rc"
}

case "${1:-}" in
  --run) run ;;
  "") echo "usage: main-gate.sh --run | main-gate.sh REMOTE URL" >&2; exit 2 ;;
  *) hook "$1" ;;
esac
exit

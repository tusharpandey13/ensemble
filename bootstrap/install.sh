#!/usr/bin/env bash
# Install ens-core (the ens CLI) and the four ens role skills into a skills directory, or check for drift.
# Usage: install.sh [--check] [--target DIR] [--changes-tool FILE] [--changes-root DIR]... [--release-ledger FILE]
#        [--ship-tool FILE] [--changes-file FILE]
#   --target DIR: the skills directory (default: $HOME/.claude/skills)
#   --check: diff each installed piece against this repo; exit 1 on drift.
#   --changes-tool FILE, --changes-root DIR (repeatable), --release-ledger FILE, --ship-tool FILE, --changes-file FILE:
#     absolute paths written to
#     DIR/ens-core/ens.install.json, the only place `ens change` reads them from. Without any of these
#     flags an existing ens.install.json is left as it is.
set -eu

check=0
tool=""
roots=""
rledger=""
stool=""
cfile=""
target="${HOME:-}/.claude/skills"
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1 ;;
    --target)
      [ $# -ge 2 ] || { echo "install.sh: --target needs a directory" >&2; exit 2; }
      target="$2"; shift ;;
    --changes-tool|--changes-root|--release-ledger|--ship-tool|--changes-file)
      [ $# -ge 2 ] || { echo "install.sh: $1 needs a path" >&2; exit 2; }
      case "$2" in /*) ;; *) echo "install.sh: $1 needs an absolute path" >&2; exit 2 ;; esac
      case "$2" in *[\"\\]*) echo "install.sh: $1: no quote or backslash in the path" >&2; exit 2 ;; esac
      case "$1" in
        --changes-tool) tool="$2" ;;
        --release-ledger) rledger="$2" ;;
        --ship-tool) stool="$2" ;;
        --changes-file) cfile="$2" ;;
        *) roots="${roots:+$roots,}\"$2\"" ;;
      esac
      shift ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "install.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$target" ] || { echo "install.sh: no target (set HOME or pass --target DIR)" >&2; exit 2; }

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(dirname "$here")"
src="$here/skills"
core="$repo/core"
core_files="ens ens.ts src hooks SKILL.md SPEC.md"

rc=0
for d in "$src"/ens-*/; do
  name="$(basename "$d")"
  if [ "$check" = 1 ]; then
    diff -r -x '*.retired' "$d" "$target/$name" || rc=1
  else
    mkdir -p "$target/$name"
    (cd "$d" && tar -cf - --exclude='*.retired' .) | (cd "$target/$name" && tar -xf -)
  fi
done

dest="$target/ens-core"
if [ "$check" = 1 ]; then
  for f in $core_files; do
    diff -r "$core/$f" "$dest/$f" || rc=1
  done
  diff "$repo/VERSION" "$dest/VERSION" || rc=1
else
  mkdir -p "$dest"
  for f in $core_files; do
    if [ -d "$core/$f" ]; then
      mkdir -p "$dest/$f"
      cp -R "$core/$f/." "$dest/$f/"
    else
      cp "$core/$f" "$dest/$f"
    fi
  done
  cp "$repo/VERSION" "$dest/VERSION"
  if [ -n "$tool$roots$rledger$stool$cfile" ]; then
    {
      printf '{"changes_tool":"%s","changes_roots":[%s]' "$tool" "$roots"
      [ -z "$rledger" ] || printf ',"release_ledger":"%s"' "$rledger"
      [ -z "$stool" ] || printf ',"ship_tool":"%s"' "$stool"
      [ -z "$cfile" ] || printf ',"changes_file":"%s"' "$cfile"
      printf '}\n'
    } > "$dest/ens.install.json"
  fi
  echo "Installed ens $(cat "$repo/VERSION") and the ens-* skills into $target"
  echo "Put ens on your PATH:"
  echo "  export PATH=\"$dest:\$PATH\""
fi
exit "$rc"

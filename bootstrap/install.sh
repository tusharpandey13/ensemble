#!/usr/bin/env bash
# Install ens-core (the ens CLI) and the four ens role skills into a skills directory, or check for drift.
# Usage: install.sh [--check] [--target DIR] [--overlay DIR] [--changes-tool FILE] [--changes-root DIR]...
#        [--release-ledger FILE] [--ship-tool FILE] [--changes-file FILE] [--ship-test CMD]
#        [--main-repo DIR] [--main-ref REF]
#   --target DIR: the skills directory (default: $HOME/.claude/skills)
#   --overlay DIR: after the public files, copy DIR's tree on top (same layout as the target, for example
#     ens-core/tool.mjs or ens-backend/SKILL.md; modes kept; every file sits inside a directory) and list
#     each file with its sha256 and added|replaced in DIR/ens-core/OVERLAY.
#   --check: diff each installed piece, file modes included, against this repo (plus the overlay, with
#     --overlay); exit 1 on drift.
#   --changes-tool FILE, --changes-root DIR (repeatable), --release-ledger FILE, --ship-tool FILE, --changes-file FILE:
#     absolute paths written to
#     DIR/ens-core/ens.install.json, the only place `ens change` reads them from. --ship-test CMD writes the
#     test command `ens change ship` passes to the ship tool. A path or command may hold no quote, backslash
#     or control character. Keys already in the file and not given stay (merged with node); a file that is not a
#     JSON object stops the install. --main-repo DIR (absolute path of the repo that holds the main branch) and --main-ref REF (default
#     main) make `ens change add` check that a switched sha is on that branch. Without any of these flags an existing ens.install.json is left as it is.
set -eu

check=0
overlay=""
tool=""
roots=""
rledger=""
stool=""
cfile=""
stest=""
mrepo=""
mref=""
target="${HOME:-}/.claude/skills"
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1 ;;
    --overlay)
      [ $# -ge 2 ] || { echo "install.sh: --overlay needs a directory" >&2; exit 2; }
      overlay="$2"; shift ;;
    --target)
      [ $# -ge 2 ] || { echo "install.sh: --target needs a directory" >&2; exit 2; }
      target="$2"; shift ;;
    --ship-test)
      [ $# -ge 2 ] || { echo "install.sh: --ship-test needs a command" >&2; exit 2; }
      [ -n "$2" ] || { echo "install.sh: --ship-test needs a command" >&2; exit 2; }
      case "$2" in *[\"\\]*|*[[:cntrl:]]*) echo "install.sh: --ship-test: no quote, backslash or control character in the command" >&2; exit 2 ;; esac
      stest="$2"
      shift ;;
    --main-ref)
      [ $# -ge 2 ] || { echo "install.sh: --main-ref needs a branch or ref name" >&2; exit 2; }
      case "$2" in [A-Za-z0-9]*) ;; *) echo "install.sh: --main-ref: must start with a letter or digit" >&2; exit 2 ;; esac
      case "$2" in *[!A-Za-z0-9._/-]*) echo "install.sh: --main-ref: only letters, digits, . _ / - are allowed" >&2; exit 2 ;; esac
      mref="$2"
      shift ;;
    --changes-tool|--changes-root|--release-ledger|--ship-tool|--changes-file|--main-repo)
      [ $# -ge 2 ] || { echo "install.sh: $1 needs a path" >&2; exit 2; }
      case "$2" in /*) ;; *) echo "install.sh: $1 needs an absolute path" >&2; exit 2 ;; esac
      case "$2" in *[\"\\]*|*[[:cntrl:]]*) echo "install.sh: $1: no quote, backslash or control character in the path" >&2; exit 2 ;; esac
      case "$1" in
        --changes-tool) tool="$2" ;;
        --release-ledger) rledger="$2" ;;
        --ship-tool) stool="$2" ;;
        --changes-file) cfile="$2" ;;
        --main-repo) mrepo="$2" ;;
        *) roots="${roots:+$roots,}\"$2\"" ;;
      esac
      shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "install.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
[ -n "$target" ] || { echo "install.sh: no target (set HOME or pass --target DIR)" >&2; exit 2; }

# The install config to write. Made before anything is installed, so that a broken file changes nothing.
config=""
if [ "$check" = 0 ] && [ -n "$tool$roots$rledger$stool$cfile$stest$mrepo$mref" ]; then
  config="$(
    printf '{"changes_tool":"%s","changes_roots":[%s]' "$tool" "$roots"
    [ -z "$rledger" ] || printf ',"release_ledger":"%s"' "$rledger"
    [ -z "$stool" ] || printf ',"ship_tool":"%s"' "$stool"
    [ -z "$cfile" ] || printf ',"changes_file":"%s"' "$cfile"
    [ -z "$stest" ] || printf ',"ship_test":"%s"' "$stest"
    [ -z "$mrepo" ] || printf ',"main_repo":"%s"' "$mrepo"
    [ -z "$mref" ] || printf ',"main_ref":"%s"' "$mref"
    printf '}'
  )"
  old="$target/ens-core/ens.install.json"
  if [ -e "$old" ]; then
    config="$(node -e '
      try {
        const old = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        if (!old || typeof old !== "object" || Array.isArray(old)) throw new Error("not a JSON object");
        const given = JSON.parse(process.argv[2]);
        if (given.changes_tool === "") delete given.changes_tool;
        if (given.changes_roots.length === 0) delete given.changes_roots;
        console.log(JSON.stringify({ ...old, ...given }));
      } catch (e) { console.error(e.message); process.exit(1); }
    ' "$old" "$config")" || { echo "install.sh: cannot keep the keys of $old; fix or remove that file (nothing installed)" >&2; exit 2; }
  fi
fi

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(dirname "$here")"
src="$here/skills"
core="$repo/core"
core_files="ens ens.ts src hooks SKILL.md SPEC.md"

# Put the public skills, the CLI and VERSION under ROOT (the skills directory layout).
build_public() {
  for d in "$src"/ens-*/; do
    name="$(basename "$d")"
    mkdir -p "$1/$name"
    (cd "$d" && tar -cf - --exclude='*.retired' .) | (cd "$1/$name" && tar -xf -)
  done
  mkdir -p "$1/ens-core"
  for f in $core_files; do
    if [ -d "$core/$f" ]; then
      mkdir -p "$1/ens-core/$f"
      cp -R "$core/$f/." "$1/ens-core/$f/"
    else
      cp "$core/$f" "$1/ens-core/$f"
    fi
  done
  cp "$repo/VERSION" "$1/ens-core/VERSION"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# One line per regular file under DIR (skipping ens.install.json): "<path> <rwx bits as an octal digit triple>".
modes() {
  (cd "$1" && for p in 400 200 100 040 020 010 004 002 001; do
    find . -type f ! -name ens.install.json -perm -"$p" | LC_ALL=C sort | while IFS= read -r f; do printf '%s %s\n' "$f" "$p"; done
  done | LC_ALL=C sort)
}

# Copy the overlay tree on top of the public tree under ROOT, keeping file modes, and write
# ROOT/ens-core/OVERLAY: one line per overlay file, "<sha256> <added|replaced> <path>", sorted by path.
apply_overlay() {
  list="$(cd "$overlay" && find . -type f | sed 's|^\./||' | LC_ALL=C sort)"
  manifest="$(mktemp)"
  printf '# ens overlay manifest v1: sha256, added|replaced (a public file), path under the skills directory\n' > "$manifest"
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    if [ -e "$1/$rel" ]; then how=replaced; else how=added; fi
    mkdir -p "$1/$(dirname "$rel")"
    cp -p "$overlay/$rel" "$1/$rel"
    printf '%s %s %s\n' "$(sha256_of "$overlay/$rel")" "$how" "$rel" >> "$manifest"
  done <<EOF
$list
EOF
  cp "$manifest" "$1/ens-core/OVERLAY"
  rm -f "$manifest"
}

if [ -n "$overlay" ]; then
  [ -d "$overlay" ] || { echo "install.sh: --overlay: not a directory: $overlay" >&2; exit 2; }
  overlay="$(cd "$overlay" && pwd)"
  if [ -n "$(find "$overlay" ! -type f ! -type d | head -n 1)" ]; then
    echo "install.sh: --overlay: only regular files and directories are allowed (no symlinks)" >&2; exit 2
  fi
  if [ -n "$(find "$overlay" -maxdepth 1 -type f | head -n 1)" ]; then
    echo "install.sh: --overlay: every file must sit inside a directory (for example ens-core/tool.mjs), not at the top of the overlay" >&2; exit 2
  fi
  nl='
'
  if [ -n "$(find "$overlay" -name "*${nl}*" | head -n 1)" ]; then
    echo "install.sh: --overlay: a file or directory name holds a newline" >&2; exit 2
  fi
  for bad in ens-core/ens.install.json ens-core/OVERLAY ens-core/VERSION; do
    [ ! -e "$overlay/$bad" ] || { echo "install.sh: --overlay: $bad is written by the installer, not the overlay" >&2; exit 2; }
  done
  stage="$(mktemp -d "${TMPDIR:-/tmp}/ens-install.XXXXXX")"
  # Remove only the directory mktemp just made (its name carries the ens-install. prefix).
  trap 'case "$stage" in */ens-install.??????) rm -rf "$stage" ;; esac' EXIT
  build_public "$stage"
  apply_overlay "$stage"
  if [ "$check" = 1 ]; then
    rc=0
    for d in "$stage"/*/; do
      name="$(basename "$d")"
      diff -rq -x ens.install.json "$d" "$target/$name" || rc=1
      if [ -d "$target/$name" ]; then
        modes "$d" > "$stage/.modes.a"; modes "$target/$name" > "$stage/.modes.b"
        if ! diff "$stage/.modes.a" "$stage/.modes.b" > "$stage/.modes.d"; then
          echo "File modes differ in $name (< this repo plus the overlay, > $target/$name):"; cat "$stage/.modes.d"; rc=1
        fi
      fi
    done
    if [ "$rc" = 0 ]; then echo "No drift: $target matches ens $(cat "$repo/VERSION") plus the overlay"
    else echo "Drift: the files above differ from ens $(cat "$repo/VERSION") plus the overlay" >&2; fi
    exit "$rc"
  fi
  for d in "$stage"/*/; do
    name="$(basename "$d")"
    mkdir -p "$target/$name"
    (cd "$d" && tar -cf - .) | (cd "$target/$name" && tar -xpf -)
  done
fi

rc=0
dest="$target/ens-core"
if [ "$check" = 1 ]; then
  for d in "$src"/ens-*/; do
    name="$(basename "$d")"
    diff -r -x '*.retired' "$d" "$target/$name" || rc=1
  done
  for f in $core_files; do
    diff -r "$core/$f" "$dest/$f" || rc=1
  done
  diff "$repo/VERSION" "$dest/VERSION" || rc=1
else
  if [ -z "$overlay" ]; then
    rm -f "$dest/OVERLAY"
    build_public "$target"
  fi
  [ -z "$config" ] || { printf '%s\n' "$config" > "$dest/.ens.install.json.new" && mv -f "$dest/.ens.install.json.new" "$dest/ens.install.json"; } || exit 1
  abs_dest="$(cd "$dest" && pwd)"
  echo "Installed ens $(cat "$repo/VERSION") and the ens-* skills into $target"
  echo "Put ens on your PATH:"
  echo "  export PATH=\"$abs_dest:\$PATH\""
fi
exit "$rc"

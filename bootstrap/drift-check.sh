#!/usr/bin/env bash
# Report whether an installed ens skills directory has drifted from a release, without writing to it.
# Usage: drift-check.sh --target DIR [--overlay DIR] [--ref TAG|SHA] [--repo PATH]
#   --target DIR: the installed skills directory to check (required)
#   --overlay DIR: the overlay that was installed on top of the public files, if any
#   --ref TAG|SHA: the release to compare against (default: the tag v<VERSION>, read from the repo's VERSION)
#   --repo PATH: the ens repository (default: the repository this script sits in)
# Method: the ref is exported with git archive into a temp directory, install.sh installs it (plus the
# overlay) into a second temp directory, and every file of each installed ens-* piece is compared with the
# target by content and by permission bits. Files in the target outside those pieces are ignored.
# Output: one JSON line on stdout:
#   {"ts","target","ref","overlay","drift":true|false,"files":[up to 50 paths],"count":N}
# Details go to stderr. Exit 0: no drift. 1: drift. 2: usage or error.
set -eEu
# An unexpected failure is an error (2), never 1, which means drift.
trap 'exit 2' ERR

die() { echo "drift-check.sh: $1" >&2; exit 2; }

target=""
overlay=""
ref=""
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(dirname "$here")"
while [ $# -gt 0 ]; do
  case "$1" in
    --target|--overlay|--ref|--repo)
      [ $# -ge 2 ] || die "$1 needs a value"
      [ -n "$2" ] || die "$1 needs a value"
      case "$2" in *[\"\\]*|*[[:cntrl:]]*) die "$1: no quote, backslash or control character in the value" ;; esac
      case "$1" in
        --target) target="$2" ;;
        --overlay) overlay="$2" ;;
        --ref) ref="$2" ;;
        --repo) repo="$2" ;;
      esac
      shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
[ -n "$target" ] || die "--target DIR is required"
[ -d "$target" ] || die "--target: not a directory: $target"
[ -z "$overlay" ] || [ -d "$overlay" ] || die "--overlay: not a directory: $overlay"
[ -d "$repo" ] || die "--repo: not a directory: $repo"
repo="$(cd "$repo" && pwd)"
if [ -z "$ref" ]; then
  [ -f "$repo/VERSION" ] || die "no VERSION in $repo; pass --ref"
  ref="v$(tr -d '[:space:]' < "$repo/VERSION")"
fi
case "$ref" in [A-Za-z0-9]*) ;; *) die "--ref: must start with a letter or digit" ;; esac
case "$ref" in *[!A-Za-z0-9._/-]*) die "--ref: only letters, digits, . _ / - are allowed" ;; esac
git -C "$repo" rev-parse --verify --quiet "$ref^{commit}" >/dev/null || die "ref not found in $repo: $ref"

work="$(mktemp -d "${TMPDIR:-/tmp}/ens-drift.XXXXXX")"
trap 'case "$work" in */ens-drift.??????) rm -rf "$work" ;; esac' EXIT
mkdir "$work/src" "$work/stage"
( set -o pipefail; git -C "$repo" archive "$ref" | tar -xpf - -C "$work/src" ) || die "git archive of $ref failed"
[ -f "$work/src/bootstrap/install.sh" ] || die "ref $ref has no bootstrap/install.sh"
if [ -n "$overlay" ]; then
  bash "$work/src/bootstrap/install.sh" --target "$work/stage" --overlay "$overlay" >/dev/null || die "install of $ref plus the overlay failed"
else
  bash "$work/src/bootstrap/install.sh" --target "$work/stage" >/dev/null || die "install of $ref failed"
fi

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# Manifest of the files under ROOT/NAME for each NAME in the list: "<path><TAB>sha:<hex>" and
# "<path><TAB>mode:<rwx bits as octal>", sorted. The installer's own config file is skipped.
manifest() {
  root="$1"; shift
  for name in "$@"; do
    [ -d "$root/$name" ] || continue
    (cd "$root" && find "$name" -type f ! -name ens.install.json | LC_ALL=C sort) | while IFS= read -r f; do
      printf '%s\tsha:%s\n' "$f" "$(sha256_of "$root/$f")"
    done
    for p in 400 200 100 040 020 010 004 002 001; do
      (cd "$root" && find "$name" -type f ! -name ens.install.json -perm -"$p") | while IFS= read -r f; do
        printf '%s\tmode:%s\n' "$f" "$p"
      done
    done
  done | LC_ALL=C sort
}

names=""
for d in "$work"/stage/*/; do
  [ -d "$d" ] || continue
  names="$names $(basename "$d")"
done
[ -n "$names" ] || die "ref $ref installs nothing"
# shellcheck disable=SC2086
manifest "$work/stage" $names > "$work/a"
# shellcheck disable=SC2086
manifest "$target" $names > "$work/b"

# Paths on either side that have a line the other side lacks.
LC_ALL=C comm -3 "$work/a" "$work/b" | sed 's/^	//' | cut -f1 | LC_ALL=C sort -u > "$work/paths"
count="$(wc -l < "$work/paths" | tr -d ' ')"

if [ "$count" = 0 ]; then
  echo "No drift: $target matches ens $ref${overlay:+ plus the overlay}" >&2
  drift=false
else
  echo "Drift: $count file(s) in $target differ from ens $ref${overlay:+ plus the overlay}:" >&2
  sed 's/^/  /' "$work/paths" >&2
  drift=true
fi

files="$(head -n 50 "$work/paths" | while IFS= read -r p; do
  q="$(printf '%s' "$p" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '"%s",' "$q"
done)"
files="${files%,}"
if [ -n "$overlay" ]; then ov="\"$overlay\""; else ov=null; fi
printf '{"ts":"%s","target":"%s","ref":"%s","overlay":%s,"drift":%s,"files":[%s],"count":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$target" "$ref" "$ov" "$drift" "$files" "$count"
if [ "$drift" = false ]; then exit 0; else exit 1; fi

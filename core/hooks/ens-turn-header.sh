#!/usr/bin/env bash
# Turn-header hook (spec: "Turn header" in core/SPEC.md). Prints `ens focus --agent <id>` (at most 6 lines)
# so a session hook can put it first in every coordinator turn.
#
# Not installed anywhere by the repo. To use it, a session hook that adds stdout to the turn's context
# (for example a prompt-submit hook) runs:   ENS_AGENT=<id> ENS_DIR=<ledger dir> core/hooks/ens-turn-header.sh
# <id> is `leader`, `backend` (the remainder backend) or `backend:<goal>`, like backend:G3.
#
# It never fails a turn: any problem (no agent id, no ledger, a slow or broken ens) prints nothing and exits 0.
# It gives ens 2 s; the owner's guard for the header is 1 s added per turn.

agent="${1:-${ENS_AGENT:-}}"
[ -n "$agent" ] || exit 0

here="$(cd "$(dirname "$0")" 2>/dev/null && pwd)" || exit 0
ens="${ENS_BIN:-$here/../ens}"
[ -x "$ens" ] || exit 0

out="$(timeout 2 "$ens" focus --agent "$agent" 2>/dev/null)" || exit 0
[ -n "$out" ] && printf '%s\n' "$out"
exit 0

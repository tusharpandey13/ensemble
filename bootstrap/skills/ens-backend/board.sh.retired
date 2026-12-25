#!/usr/bin/env bash
# Rebuild BOARD.md from the ledger. The board is derived; this script is its only writer.
# Usage: board.sh <ENS_DIR>
set -euo pipefail
dir=${1:?usage: board.sh ENS_DIR}
now=$(date +%s)
asof=$(date '+%d-%b %H:%M')
today=$(date +%F)

jq -rs --argjson now "$now" --arg asof "$asof" --arg today "$today" '
  def epoch: (.[0:19] + "Z" | fromdateiso8601) as $t
    | (.[19:] | if test("^[+-][0-9]{2}:[0-9]{2}$")
        then (if .[0:1] == "-" then -1 else 1 end) * ((.[1:3]|tonumber)*3600 + (.[4:6]|tonumber)*60)
        else 0 end) as $off
    | $t - $off;
  def cut($n): if length > $n then .[0:$n-1] + "…" else . end;
  def item: .d.item // .d.id;
  def runkey: "\(.d.task)/\(.d.run)";

  . as $L
  | ([$L[] | select(.ev == "OwnerItemAnswered" or .ev == "OwnerItemWithdrawn") | item]) as $closed
  | ([$L[] | select(.ev == "OwnerItemQueued") | select(item as $i | $closed | index($i) | not)]) as $waiting
  | ([$L[] | select(.ev | IN("RunEnded","RunLost","RunError","RunStopped")) | runkey]) as $ended
  | ([$L[] | select(.ev == "TaskStarted") | select(runkey as $k | $ended | index($k) | not)]
      | map({key: runkey, min: (($now - (.ts | epoch)) / 60 | floor)})) as $running
  | ([$L[] | select(.ev == "HoldEnded") | .d.scope]) as $released
  | ([$L[] | select(.ev == "HoldSet") | select(.d.scope as $s | $released | index($s) | not)]) as $held
  | ([$L[] | select(.ts[0:10] == $today)]) as $day
  | "AS OF · \($asof)",
    "",
    "WAITING ON YOU",
    (if $waiting == [] then "  nothing" else
      ($waiting[] | "  \(item) \(.d.title // .d.why_you // "" | cut(28))",
                    "     \(.d.place // "?"), ~\(.d.minutes // "?") min\(if .d.recommended then ", rec \(.d.recommended)" else "" end)")
     end),
    "",
    "RUNNING",
    (if $running == [] then "  nothing" else ($running[] | "  \(.key | cut(28)) \(.min) min") end),
    "",
    "HELD",
    (if $held == [] then "  nothing" else ($held[] | "  \(.d.scope) until \(.d.end // "?")") end),
    "",
    "LATE",
    ([$running[] | select(.min > 60)] | if . == [] then "  nothing" else (.[] | "  \(.key | cut(28)) \(.min) min") end),
    "",
    "TODAY",
    "  tasks done \([$day[] | select(.ev == "TaskDone")] | length) · goals done \([$day[] | select(.ev == "GoalDone")] | length)",
    "  lost \([$day[] | select(.ev | IN("RunLost","RunError"))] | length) · stopped \([$day[] | select(.ev == "RunStopped")] | length)"
' "$dir/ledger.jsonl" > "$dir/BOARD.md.new"
mv "$dir/BOARD.md.new" "$dir/BOARD.md"

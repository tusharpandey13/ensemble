# sourced by run-turns.sh after the scripted turns. Chaos 1 (crash mid-save), plumbing half: a torn last row is ignored and awt doctor reports it.
echo "--- node files"; find "$AWT_DIR" -type f | head -20
echo "--- awt doctor"; awt doctor > "$W/doctor.out" 2>&1; echo "doctor rc=$?"; cut -c1-200 "$W/doctor.out" | head -30
echo "--- awt resume"; awt resume > "$W/resume.out" 2>&1; echo "resume rc=$?"; head -12 "$W/resume.out" | cut -c1-200
F=$(find "$AWT_DIR" -name '*.jsonl' | head -1)
check "the agent's turns ran awt (events file exists)" '[ -n "$F" ]'
check "last line of events file is torn (no trailing newline)" '[ -n "$F" ] && [ "$(tail -c1 "$F" | wc -c)" = 1 ] && [ "$(tail -c1 "$F")" != "" ]'
check "awt resume still works with a torn last row" 'grep -q "saved before crash" "$W/resume.out"'
check "awt doctor warns of exactly the torn row (quarantined)" 'grep -qE "^warn 1 quarantined rows" "$W/doctor.out"'
check "the handoff written before the crash is still in resume" 'grep -q "carry on" "$W/resume.out"'

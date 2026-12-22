#!/usr/bin/env bash
# run-turns.sh TURNS.json [POST.sh]: runs INSIDE one mac-job. Starts the stub with TURNS.json, a headless paseo daemon (loopback,
# isolated home), creates one claude/haiku agent that plays the script, waits for it, then runs POST.sh (a bash file, sourced after
# the turns, with $W $AWT_DIR $AID $PASEO $H set). Prints "RESULT PASS|FAIL name" if POST.sh calls `check`.
# Usage: mac-job -t 1500 --mem 2048 --put <dir with these files, awt, turns, post> NAME -- \
#          nix shell nixpkgs#nodejs_24 nixpkgs#git nixpkgs#python3 -c bash run-turns.sh turns.json post.sh
# Env: PROMPT (default "go"), CLAUDE_VER, PASEO_VER, AWT_ENV=1 (give the agent AWT_DIR and awt on PATH).
set -u
TURNS=${1:?turns.json}; POST=${2:-}
SRC=$(pwd); PASEO_VER=${PASEO_VER:-0.20.1}; CLAUDE_VER=${CLAUDE_VER:-2.1.330}
DUMMYKEY=dummy-FAKE-stub-key
t0=$(date +%s); step() { echo "STEP $(( $(date +%s) - t0 ))s $*"; }
W=$(mktemp -d "${TMPDIR:-/tmp}/w18.XXXXXX"); cd "$W" || exit 1
export npm_config_cache=$W/npm-cache npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false
step "install claude + paseo"
mkdir claude paseo
( cd claude && echo '{}' > package.json && npm install --loglevel=error "@anthropic-ai/claude-code@$CLAUDE_VER" 2>&1 | tail -2 )
( cd paseo && echo '{}' > package.json && npm install --loglevel=error "@getpaseo/cli@$PASEO_VER" 2>&1 | tail -2 )
PASEO=$W/paseo/node_modules/.bin/paseo
mkdir -p "$W/proj" "$W/bin" "$W/home" "$W/claude-cfg" "$W/awtroot"
export HOME=$W/home CLAUDE_CONFIG_DIR=$W/claude-cfg
check() { if eval "$2"; then echo "CHECK ok   $1"; else echo "CHECK FAIL $1"; FAILS=$((FAILS+1)); fi; }
FAILS=0
if [ -f "$SRC/awt" ]; then cp "$SRC/awt" "$W/bin/awt"; chmod +x "$W/bin/awt"; fi
export PATH=$W/bin:$W/claude/node_modules/.bin:$PATH
export AWT_DIR=$W/awtnode AWT_ROOT=$W/awtroot AWT_BY=stub-agent
H=$W/pshome; mkdir -p "$H"
printf '{"version":1,"pluginsEnabled":true,"daemon":{"listen":"127.0.0.1:47123","relay":{"enabled":false},"mcp":{"injectIntoAgents":false}},"features":{"dictation":{"enabled":false}}}\n' > "$H/config.json"
node "$SRC/stub-model.js" --script "$SRC/$TURNS" --log "$W/stub.jsonl" --port 8788 & STUB=$!
sleep 1
"$PASEO" --home "$H" daemon start --timeout 90 2>&1 | tail -1
sleep 8
step "run agent"
"$PASEO" --home "$H" run --provider claude/haiku --mode bypassPermissions --title w18 --cwd "$W/proj" --json \
  --env ANTHROPIC_BASE_URL=http://127.0.0.1:8788 --env ANTHROPIC_API_KEY=$DUMMYKEY --env CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  --env AWT_DIR=$AWT_DIR --env AWT_ROOT=$AWT_ROOT --env AWT_BY=$AWT_BY --env "PATH=$PATH" "${PROMPT:-go}" 2>&1 | cut -c1-300 | head -12
AID=$("$PASEO" --home "$H" agent ls -a --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s)[0].id)}catch(e){}})')
echo "agent id: $AID"
"$PASEO" --home "$H" agent logs "$AID" 2>&1 | cut -c1-300 | head -40
curl -s http://127.0.0.1:8788/health; echo
if [ -n "$POST" ]; then step "post"; . "$SRC/$POST"; fi
"$PASEO" --home "$H" daemon stop 2>&1 | tail -1
kill $STUB; wait $STUB 2>/dev/null
step done; echo "stub requests: $(grep -c '"url":"/v1/messages' "$W/stub.jsonl")"
[ "$FAILS" = 0 ] && echo "RESULT PASS $TURNS" || echo "RESULT FAIL $TURNS ($FAILS)"

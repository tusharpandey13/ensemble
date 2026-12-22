#!/usr/bin/env bash
# spike.sh: runs INSIDE one mac-job (container, nix node). Proves claude-code 2.1.330 completes turns against stub-model.js,
# then (phase B) that a headless paseo 0.20.1 daemon runs a scripted agent turn against it. No credential; a FAKE dummy key only.
# Usage: mac-job -t 1500 --mem 2048 --put tools/stub-model w18-spike -- nix shell nixpkgs#nodejs_24 nixpkgs#git -c bash spike.sh [A|AB]
set -u
PHASES=${1:-AB}
SRC=$(pwd)
PASEO_VER=${PASEO_VER:-0.20.1}; CLAUDE_VER=${CLAUDE_VER:-2.1.330}
DUMMYKEY=dummy-FAKE-stub-key
t0=$(date +%s); step() { echo "STEP $(( $(date +%s) - t0 ))s $*"; }
W=$(mktemp -d "${TMPDIR:-/tmp}/w18.XXXXXX"); cd "$W" || exit 1
export npm_config_cache=$W/npm-cache npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false
step "install claude"
mkdir claude && ( cd claude && echo '{}' > package.json && npm install --loglevel=error "@anthropic-ai/claude-code@$CLAUDE_VER" 2>&1 | tail -3 )
CLAUDE=$W/claude/node_modules/.bin/claude
echo "claude: $("$CLAUDE" --version 2>&1 | head -1)"
if [ "$PHASES" = AB ]; then
  step "install paseo"
  mkdir paseo && ( cd paseo && echo '{}' > package.json && npm install --loglevel=error "@getpaseo/cli@$PASEO_VER" 2>&1 | tail -3 )
fi

unset CLAUDE_CODE_OAUTH_TOKEN
export ANTHROPIC_API_KEY=$DUMMYKEY ANTHROPIC_BASE_URL=http://127.0.0.1:8788
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_AUTOUPDATER=1
export CLAUDE_CONFIG_DIR=$W/claude-cfg; mkdir -p "$CLAUDE_CONFIG_DIR" "$W/proj"
export HOME=$W/home; mkdir -p "$HOME"

run_stub() { # $1 script $2 log
  node "$SRC/stub-model.js" --script "$1" --log "$2" --port 8788 & STUB=$!
  sleep 1
}

step "A1 plain text turn"
echo '[{"text":"hello from the stub"}]' > "$W/t-text.json"
run_stub "$W/t-text.json" "$W/a1.jsonl"
( cd "$W/proj" && timeout 120 "$CLAUDE" -p "hi" 2>&1 | head -20; echo "rc=${PIPESTATUS[0]}" )
curl -s http://127.0.0.1:8788/health; echo
kill $STUB; wait $STUB 2>/dev/null
echo "--- request log A1"; cat "$W/a1.jsonl"

step "A2 tool turn (Bash echo ok) with --permission-mode bypassPermissions"
run_stub "$SRC/spike-tool.json" "$W/a2.jsonl"
( cd "$W/proj" && timeout 120 "$CLAUDE" -p "do it" --permission-mode bypassPermissions 2>&1 | head -20; echo "rc=${PIPESTATUS[0]}" )
echo "proof file: $(cat "$W/proj/stub-proof.txt" 2>&1)"
curl -s http://127.0.0.1:8788/health; echo
kill $STUB; wait $STUB 2>/dev/null
echo "--- request log A2"; cat "$W/a2.jsonl"

step "A3 streaming-json output (what paseo uses)"
echo '[{"text":"stream ok"}]' > "$W/t-s.json"
run_stub "$W/t-s.json" "$W/a3.jsonl"
( cd "$W/proj" && timeout 120 "$CLAUDE" -p "hi" --output-format stream-json --verbose 2>&1 | cut -c1-200 | head -12 )
kill $STUB; wait $STUB 2>/dev/null

if [ "$PHASES" = AB ]; then
  step "B daemon"
  PASEO=$W/paseo/node_modules/.bin/paseo
  H=$W/pshome; mkdir -p "$H"; PORT=47123
  printf '{"version":1,"pluginsEnabled":true,"daemon":{"listen":"127.0.0.1:%s","relay":{"enabled":false},"mcp":{"injectIntoAgents":false}},"features":{"dictation":{"enabled":false}}}\n' "$PORT" > "$H/config.json"
  export PATH=$W/claude/node_modules/.bin:$PATH
  run_stub "$SRC/spike-tool.json" "$W/b.jsonl"
  "$PASEO" --home "$H" daemon start --timeout 90 2>&1 | tail -3
  sleep 8
  "$PASEO" --home "$H" provider ls 2>&1 | head -8
  step "B run agent"
  "$PASEO" --home "$H" run --provider claude/haiku --mode bypassPermissions --title w18 --cwd "$W/proj" --json \
    --env ANTHROPIC_BASE_URL=http://127.0.0.1:8788 --env ANTHROPIC_API_KEY=$DUMMYKEY \
    --env CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 "do it" 2>&1 | cut -c1-400 | head -20
  step "B after run"
  "$PASEO" --home "$H" agent ls -a --json 2>&1 | cut -c1-600 | head -5
  AID=$("$PASEO" --home "$H" agent ls -a --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s)[0].id)}catch(e){}})')
  echo "agent id: $AID"
  [ -n "$AID" ] && "$PASEO" --home "$H" agent logs "$AID" 2>&1 | cut -c1-300 | head -30
  echo "proof file: $(cat "$W/proj/stub-proof.txt" 2>&1)"
  curl -s http://127.0.0.1:8788/health; echo
  "$PASEO" --home "$H" daemon stop 2>&1 | tail -1
  kill $STUB; wait $STUB 2>/dev/null
  echo "--- request log B"; cat "$W/b.jsonl"
fi
step done

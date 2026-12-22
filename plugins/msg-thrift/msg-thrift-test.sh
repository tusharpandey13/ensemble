#!/usr/bin/env bash
# msg-thrift tests (c80m.sh form). Usage: msg-thrift-test.sh [HOOK]   (default: msg-thrift.py beside this script)
PY=python3
HERE="$(cd "$(dirname "$0")" && pwd)"
HOOK="${1:-$HERE/msg-thrift.py}"
D="$(mktemp -d "${TMPDIR:-/tmp}/msgthrift.XXXXXX")"
trap 'rm -rf "$D"' EXIT
mkdir -p "$D/agents/ws"
AG="$D/agents"
LEAD=11111111-1111-1111-1111-111111111111
WORK=22222222-2222-2222-2222-222222222222
echo '{"labels":{"ens.role":"lead"}}' >"$D/agents/ws/$LEAD.json"
echo '{"labels":{"ens.role":"worker"}}' >"$D/agents/$WORK.json"
miss=0; pass=0
# verdict TOOL JSONINPUT [AGENTID]
verdict() { local out; out=$(printf '%s' "$2" | PASEO_AGENT_ID="$3" $PY -I -S "$HOOK" "$AG" 2>/dev/null); local rc=$?
  local r=allow; [[ $out == *'"permissionDecision": "deny"'* ]] && r=deny; [[ $rc != 0 ]] && r="rc$rc"
  [[ $out == *updatedInput* ]] && r=updatedInput; echo "$r"; }
mk() { $PY -c 'import json,sys;print(json.dumps({"tool_name":sys.argv[1],"tool_input":json.loads(sys.argv[2])}))' "$1" "$2"; }
t() { # want label tool input [agent]
  local r; r=$(verdict "$3" "$(mk "$3" "$4")" "$5")
  if [[ $r == "$1" ]]; then pass=$((pass+1)); echo "ok   $1 | $2"; else miss=$((miss+1)); echo "MISS want $1 got $r | $2"; fi; }
S=mcp__paseo__send_agent_prompt; C=mcp__paseo__create_agent
echo "# M1 finish notices"
t allow "notify false" $S '{"agentId":"x","prompt":"[agent] please build it","notifyOnFinish":false}' $WORK
t allow "[notify] line 1" $S '{"agentId":"x","prompt":"[notify] blocked on you\nmore","notifyOnFinish":true}' $WORK
t deny  "[notify] only on line 2" $S '{"agentId":"x","prompt":"[agent] go build\n[notify]","notifyOnFinish":true}' $WORK
t allow "true from lead" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":true}' $LEAD
t deny  "true from worker" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":true}' $WORK
t deny  "absent from worker" $S '{"agentId":"x","prompt":"[agent] go build it"}' $WORK
t deny  "absent from lead" $S '{"agentId":"x","prompt":"[agent] go build it"}' $LEAD
t deny  "true, no record" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":true}' 33333333-3333-3333-3333-333333333333
t deny  "true, no agent id" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":true}' ""
t deny  "true, path-like agent id" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":true}' "../x"
t allow "create_agent false" $C '{"initialPrompt":"do the thing","notifyOnFinish":false}' $WORK
t deny  "create_agent absent" $C '{"initialPrompt":"do the thing"}' $WORK
t allow "create_agent [notify]" $C '{"initialPrompt":"[notify] x","notifyOnFinish":true}' $WORK
t allow "create_agent true from lead" $C '{"initialPrompt":"do the thing","notifyOnFinish":true}' $LEAD
t allow "regression: ALARM line 1, non-coordinator, absent" $S '{"agentId":"x","prompt":"ALARM disk full"}' $WORK
t allow "regression: urgent line 1, absent" $C '{"initialPrompt":"urgent: do the thing"}' $WORK
t allow "regression: notifyOnFinish string false" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":"false"}' $WORK
t allow "regression: notifyOnFinish string False" $C '{"initialPrompt":"do the thing","notifyOnFinish":"False"}' $WORK
t deny  "string true from worker" $S '{"agentId":"x","prompt":"[agent] go build it","notifyOnFinish":"true"}' $WORK
t allow "other tool ignored" Bash '{"command":"ls"}' $WORK
echo "# M3 bare acks (notifyOnFinish false in all)"
for p in "noted" "[agent] ack" "[agent]" "[agent]   " "Thanks, received." "[agent] got it, thank you" "will do" "roger. noted" "[agent] !!!" "..."; do
  t deny "ack: $p" $S "$($PY -c 'import json,sys;print(json.dumps({"agentId":"x","prompt":sys.argv[1],"notifyOnFinish":False}))' "$p")" $WORK; done
for p in "ok" "okay" "OK" "ok." "Understood" "done" "Done!" "[agent] done." "🚨" "🚨🚨🚨" "⚠️" "[agent] 🚨" "DONE: sha 1a2b3c4d, 12/12 pass" "ok, run it" "noted, but why?" "[agent] noted, see /tmp/x" "[agent] ok CH-20261222-42" "got it, F-12 is next" \
  "[agent] noted, bus is down" "ALARM noted" "urgent ok" "[notify] ok" "approved" "thanks, ship it" "blocked on the gate" \
  "ack, then some longer text that goes on well past the one hundred and twenty character limit so it must never count as a bare acknowledgement"; do
  t allow "real: $p" $S "$($PY -c 'import json,sys;print(json.dumps({"agentId":"x","prompt":sys.argv[1],"notifyOnFinish":False}))' "$p")" $WORK; done
for p in "ack 完成" "thanks 👍" "received ✅" "noted 🚨"; do
  t allow "non-ASCII content: $p" $S "$($PY -c 'import json,sys;print(json.dumps({"agentId":"x","prompt":sys.argv[1],"notifyOnFinish":False}))' "$p")" $WORK; done
t deny "bare ASCII ack still denied" $S '{"agentId":"x","prompt":"thanks","notifyOnFinish":false}' $WORK
t allow "M3 not on create_agent" $C '{"initialPrompt":"noted","notifyOnFinish":false}' $WORK
echo "# fail open"
r=$(printf 'not json' | PASEO_AGENT_ID=$WORK $PY -I -S "$HOOK" 2>&1); rc=$?
[[ -z $r && $rc == 0 ]] && { pass=$((pass+1)); echo "ok   unparseable -> allow silent"; } || { miss=$((miss+1)); echo "MISS unparseable: rc=$rc out=$r"; }
r=$(printf '{"tool_name":"mcp__paseo__send_agent_prompt","tool_input":{"prompt":5,"notifyOnFinish":false}}' | $PY -I -S "$HOOK" 2>&1); rc=$?
[[ -z $r && $rc == 0 ]] && { pass=$((pass+1)); echo "ok   odd types -> allow silent"; } || { miss=$((miss+1)); echo "MISS odd types: rc=$rc out=$r"; }
r=$(printf '{"tool_name":"mcp__paseo__send_agent_prompt","tool_input":{"prompt":"x"}}' | PASEO_AGENT_ID=$LEAD $PY -I -S "$HOOK" "$D/nope" 2>&1)
[[ $r == *deny* ]] && { pass=$((pass+1)); echo "ok   missing agents dir, M1 still denies (non-coordinator)"; } || { miss=$((miss+1)); echo "MISS missing agents dir: $r"; }
# stray non-directory argv[1] must fall back to AGENTS: use a copy whose AGENTS constant points at the fixture
$PY -c 'import sys;s=open(sys.argv[1]).read();open(sys.argv[3],"w").write(s.replace("/var/lib/paseo/.paseo/agents",sys.argv[2]))' "$HOOK" "$AG" "$D/hook-copy.py"
touch "$D/stray"
r=$(printf '{"tool_name":"mcp__paseo__send_agent_prompt","tool_input":{"prompt":"[agent] go build it","notifyOnFinish":true}}' | PASEO_AGENT_ID=$LEAD $PY -I -S "$D/hook-copy.py" "$D/stray" 2>&1)
[[ -z $r ]] && { pass=$((pass+1)); echo "ok   stray non-dir argv[1] still finds the coordinator record"; } || { miss=$((miss+1)); echo "MISS stray argv: $r"; }
t deny "coordinator, notifyOnFinish absent (doc: denied)" $S '{"agentId":"x","prompt":"[agent] go build it"}' $LEAD
echo "MSG-THRIFT PASS $pass MISS $miss"
[[ $miss == 0 ]]

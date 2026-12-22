#!/usr/bin/env python3
"""msg-thrift: PreToolUse hook for mcp__paseo__create_agent and mcp__paseo__send_agent_prompt (CH-20261222-42).

M1: deny a missing/true notifyOnFinish unless line 1 has [notify] or the caller is a coordinator (lead|backend|ceo).
M3: deny a bare ack sent with send_agent_prompt.
Fails open: any exception or unparseable input allows (exit 0, no output). Never returns updatedInput.
Run as: python3 -I -S msg-thrift.py. Test override: ENS_AGENTS_DIR.
"""
import os
import sys

AGENTS = "/var/lib/paseo/.paseo/agents"
COORD = ("lead", "backend", "ceo")
M1_FIX = "fix: add notifyOnFinish:false, or put [notify] on line 1 if you are blocked on this agent"
M3_FIX = "fix: no reply needed; end your turn with a bare [agent]"
VERBS = ("do", "run", "check", "send", "fix", "review", "decide", "approve", "build", "ship", "merge",
         "start", "stop", "answer", "reply", "confirm")
ACKS = ("noted", "ack", "acknowledged", "thanks", "received", "ok", "okay", "done", "roger", "understood")
ACK_PHRASES = ("thank you", "got it", "will do")
LOUD = ("[notify]", "ALARM", "alarm", "urgent", "URGENT")


def is_coordinator(aid):
    import json
    base = os.environ.get("ENS_AGENTS_DIR") or AGENTS
    if not aid or "/" in aid or ".." in aid or not os.path.isdir(base):
        return False
    subs = [""] + [d for d in sorted(os.listdir(base)) if os.path.isdir(os.path.join(base, d))]
    for s in subs:
        p = os.path.join(base, s, aid + ".json")
        if os.path.isfile(p):
            with open(p) as f:
                return ((json.load(f).get("labels") or {}).get("ens.role")) in COORD
    return False


def m1(ti, text):
    if ti.get("notifyOnFinish") is False:
        return None
    first = text.split("\n", 1)[0]
    if "[notify]" in first:
        return None
    if ti.get("notifyOnFinish") is True and is_coordinator(os.environ.get("PASEO_AGENT_ID", "")):
        return None
    return M1_FIX


def m3(text):
    import re
    if any(w in text for w in LOUD):
        return None
    body = text.strip()
    if body.startswith("[agent]"):
        body = body[len("[agent]"):]
    body = body.strip()
    if len(body) >= 120 or "?" in body:
        return None
    if re.search(r"CH-|\bF-|\bbus\b|[0-9a-fA-F]{8,}|(^|\s)/", body):
        return None
    low = body.lower()
    for ph in ACK_PHRASES:
        low = low.replace(ph, " ")
    words = re.findall(r"[a-z0-9']+", low)
    if any(w in VERBS for w in words):
        return None
    if all(w in ACKS for w in words):
        return M3_FIX
    return None


def main():
    import json
    d = json.loads(sys.stdin.read())
    name = d.get("tool_name") or ""
    ti = d.get("tool_input") or {}
    reason = None
    if name == "mcp__paseo__create_agent":
        reason = m1(ti, str(ti.get("initialPrompt") or ""))
    elif name == "mcp__paseo__send_agent_prompt":
        text = str(ti.get("prompt") or "")
        reason = m1(ti, text) or m3(text)
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)

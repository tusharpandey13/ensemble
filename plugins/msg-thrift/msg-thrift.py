#!/usr/bin/env python3
"""msg-thrift: PreToolUse hook for mcp__paseo__create_agent and mcp__paseo__send_agent_prompt (CH-20261222-42).

M1: deny a missing or true notifyOnFinish unless line 1 has [notify]; notifyOnFinish:true from a coordinator
(lead|backend|ceo) is allowed, but a coordinator with notifyOnFinish absent is denied.
M3: deny a bare ack sent with send_agent_prompt.
Fails open: any exception or unparseable input allows (exit 0, no output). Never returns updatedInput.
Run as: python3 -I -S msg-thrift.py [AGENTS_DIR]. The optional argument is for tests; production passes none.
"""
import os
import string
import sys
import unicodedata

AGENTS = "/var/lib/paseo/.paseo/agents"
COORD = ("lead", "backend", "ceo")
M1_FIX = "fix: add notifyOnFinish:false, or put [notify] on line 1 if you are blocked on this agent"
M3_FIX = ("fix: if this answers a question or reports a result, say it (yes / approved / done: <what>); "
          "otherwise end your turn with a bare [agent]")
VERBS = ("do", "run", "check", "send", "fix", "review", "decide", "approve", "build", "ship", "merge",
         "start", "stop", "answer", "reply", "confirm")
ACKS = ("noted", "ack", "acknowledged", "thanks", "received", "roger")
ACK_PHRASES = ("thank you", "got it", "will do")
LOUD = ("[notify]", "ALARM", "alarm", "urgent", "URGENT")


def is_coordinator(aid, base=AGENTS):
    import json
    if not aid or "/" in aid or ".." in aid or not os.path.isdir(base):
        return False
    subs = [""] + [d for d in sorted(os.listdir(base)) if os.path.isdir(os.path.join(base, d))]
    for s in subs:
        p = os.path.join(base, s, aid + ".json")
        if os.path.isfile(p):
            with open(p) as f:
                return ((json.load(f).get("labels") or {}).get("ens.role")) in COORD
    return False


def m1(ti, text, base=AGENTS):
    nof = ti.get("notifyOnFinish")
    if nof is False or (isinstance(nof, str) and nof.strip().lower() == "false"):
        return None
    first = text.split("\n", 1)[0]
    if any(w in first for w in LOUD):
        return None
    if nof is True and is_coordinator(os.environ.get("PASEO_AGENT_ID", ""), base):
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
    if any(ord(c) > 127 and not c.isspace() and not unicodedata.category(c).startswith("P") for c in low):
        return None  # non-ASCII letter, symbol or emoji is content
    words = re.findall(r"[a-z0-9']+", low)
    if any(w in VERBS for w in words):
        return None
    if not words:
        # no words: deny only if nothing is left but ack phrases, whitespace and ASCII punctuation; emoji etc. are content
        return M3_FIX if all(c in string.punctuation or c.isspace() for c in low) else None
    if all(w in ACKS for w in words):
        return M3_FIX
    return None


def main(base=AGENTS):
    import json
    d = json.loads(sys.stdin.read())
    name = d.get("tool_name") or ""
    ti = d.get("tool_input") or {}
    reason = None
    if name == "mcp__paseo__create_agent":
        reason = m1(ti, str(ti.get("initialPrompt") or ""), base)
    elif name == "mcp__paseo__send_agent_prompt":
        text = str(ti.get("prompt") or "")
        reason = m1(ti, text, base) or m3(text)
    if reason:
        sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                            "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    try:
        main(sys.argv[1] if len(sys.argv) > 1 and os.path.isdir(sys.argv[1]) else AGENTS)
    except Exception:
        pass
    sys.exit(0)

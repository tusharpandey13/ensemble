// A reference simulator of the delivery rules in the Wakes section of core/SPEC.md, run over the walk's per-step open sets.
// It is not the paseo-pipeline module: it exists so volume (§5.3) and the reminder/escalation behaviour can be scored from a replay.
// Rules modelled: level-triggered send of every key not yet sent, one batch per target per step, one wake in flight per target
// (cleared by a ledger line from that role, or after 10 min), one reminder 30 min after the send, one leader line 30 min after that,
// no reminder or escalation for a parked wait or for an alarm, nothing for `unrouted`, one leader line and nothing else on `hold`.
import type { Line, StepRes } from "./lib.ts";

const MIN = 60_000;
export type Msg = { ms: number; to: string; kind: "new" | "reminder" | "escalation" | "hold"; keys: string[]; carried?: string[] };
export type Ops = { [stepIndex: number]: "lose-state" | "restart" };
export type KeySend = { to: string; firstSentMs: number | null; reminderMs: number | null; escalationMs: number | null; parkedOnly: boolean };

const roleMatches = (to: string, by: string): boolean => (to === "leader" ? by === "lead" || by === "leader" : by === "backend" || by === to);

export function simulate(steps: StepRes[], lines: Line[], ops: Ops = {}): { msgs: Msg[]; keys: Map<string, KeySend> } {
  const msgs: Msg[] = [];
  const sendLog = new Map<string, any>();
  const state = new Map<string, KeySend & { sends: number; lastMs: number; kind: string; subject: string }>();
  const inflight = new Map<string, { ms: number; n: number }>();
  let held = false;
  for (let si = 0; si < steps.length; si++) {
    const s = steps[si];
    const op = ops[si];
    if (op === "lose-state") { state.clear(); inflight.clear(); }
    if (op === "restart") { for (const [k, st] of [...state]) if (inflight.has(st.to)) state.delete(k); inflight.clear(); } // a queued wake died with the daemon: every in-flight send counts as unsent
    if (s.mode === "hold") {
      if (!held) msgs.push({ ms: s.nowMs, to: "leader", kind: "hold", keys: [] });
      held = true;
      continue;
    }
    held = false;
    if (s.mode !== "deliver") continue; // off and shadow send nothing
    const open = new Map(s.wakes.map((w) => [w.key, w]));
    for (const k of [...state.keys()]) if (!open.has(k)) state.delete(k);
    // an agent's in-flight wake ends when that role writes a ledger line, or after 10 min
    for (const [to, f] of [...inflight]) {
      const acted = lines.slice(f.n, s.n).some((l) => roleMatches(to, l.by));
      if (acted || s.nowMs - f.ms >= 10 * MIN) inflight.delete(to);
    }
    const batch = new Map<string, { kind: Msg["kind"]; keys: string[] }[]>();
    const add = (to: string, kind: Msg["kind"], key: string) => {
      const b = batch.get(to) ?? [];
      let m = b.find((x) => x.kind === kind);
      if (!m) { m = { kind, keys: [] }; b.push(m); }
      m.keys.push(key);
      batch.set(to, b);
    };
    const escal: string[] = [];
    for (const w of s.wakes) {
      if (w.to === "unrouted") continue;
      const st = state.get(w.key);
      if (!st) { if (!inflight.has(w.to)) add(w.to, "new", w.key); continue; }
      if (w.kind === "alarm" || w.parked) continue;
      if (st.sends === 1 && s.nowMs - st.lastMs >= 30 * MIN && !inflight.has(w.to)) add(w.to, "reminder", w.key);
      else if (st.sends === 2 && s.nowMs - st.lastMs >= 30 * MIN) escal.push(w.key);
    }
    for (const [to, parts] of batch) {
      const keys = parts.flatMap((p) => p.keys);
      const carried = keys.some((k) => /^(run-finished|deadline):/.test(k)) ? s.wakes.filter((w) => w.to === to && w.kind === "cleared-wait" && w.parked && state.has(w.key)).map((w) => w.key) : [];
      msgs.push({ ms: s.nowMs, to, kind: parts.some((p) => p.kind === "new") ? "new" : "reminder", keys, carried });
      inflight.set(to, { ms: s.nowMs, n: s.n });
      for (const p of parts) for (const k of p.keys) {
        const w = open.get(k)!;
        const st = state.get(k) ?? { to, firstSentMs: s.nowMs, reminderMs: null, escalationMs: null, parkedOnly: false, sends: 0, lastMs: s.nowMs, kind: w.kind, subject: w.subject };
        st.sends += 1; st.lastMs = s.nowMs;
        if (p.kind === "reminder") st.reminderMs = s.nowMs;
        st.parkedOnly = !!w.parked && st.sends === 1;
        state.set(k, st);
      }
    }
    if (escal.length > 0) {
      msgs.push({ ms: s.nowMs, to: "leader", kind: "escalation", keys: escal });
      for (const k of escal) { const st = state.get(k)!; st.sends += 1; st.lastMs = s.nowMs; st.escalationMs = s.nowMs; }
    }
    // remember the final send record of each key for the report
    for (const [k, st] of state) if (!sendLog.has(k)) sendLog.set(k, st);
  }
  const keys = new Map<string, KeySend>();
  for (const [k, st] of sendLog) keys.set(k, { to: st.to, firstSentMs: st.firstSentMs, reminderMs: st.reminderMs, escalationMs: st.escalationMs, parkedOnly: st.parkedOnly });
  return { msgs, keys };
}

// board(state, anomalies, now) -> string. Pure. At most 40 columns, plain text.
import { parseTs } from "./events.ts";
import { describeWait } from "./check.ts";
import type { Anomaly } from "./check.ts";
import type { State } from "./reduce.ts";

const WIDTH = 40;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cut(s: string): string {
  const chars = [...s];
  return chars.length > WIDTH ? chars.slice(0, WIDTH - 1).join("") + "…" : chars.join("");
}

/** `now` is an ISO time with offset; local date and time are read from its own text. */
function asOf(now: string): string {
  const m = /^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(now);
  return m ? `${m[2]}-${MON[Number(m[1]) - 1] ?? m[1]} ${m[3]}` : now;
}

export function board(state: State, anomalies: Anomaly[], now: string): string {
  const nowMs = parseTs(now) ?? 0;
  const out: string[] = [];
  const section = (title: string, rows: string[]) => {
    out.push(title);
    if (rows.length === 0) out.push("  -");
    for (const r of rows) out.push(cut("  " + r.replace(/\s+/g, " ").trim()));
  };

  out.push(cut(`AS OF · ${asOf(now)}`));

  const errors = anomalies.filter((a) => a.severity === "error");
  section("CHECK", errors.length === 0
    ? ["clean"]
    : [`${errors.length} error${errors.length === 1 ? "" : "s"}`, ...errors.slice(0, 3).map((a) => `${a.code} ${a.subject}`)]);

  // GOALS: one line per open goal: id, rate, hours since its last milestone (ms) or since it was added (add), owner.
  section("GOALS", Object.values(state.goals).filter((g) => g.state === "open").map((g) => {
    let rate: number | undefined;
    for (const p of state.prio.sets) if (p.goal === g.id && p.rate !== undefined) rate = p.rate;
    const hours = (ts: string) => { const t = parseTs(ts); return t === null ? "?" : `${Math.max(0, Math.floor((nowMs - t) / 3_600_000))}h`; };
    const ms = [state.prio.lastReached[g.id], state.prio.noteReached[g.id]].filter((x): x is string => !!x).sort((a, b) => (parseTs(a) ?? 0) - (parseTs(b) ?? 0)).pop();
    const since = ms ? `${hours(ms)} ms` : `${hours(g.opened ?? g.ts)} add`;
    return `${g.id} ${rate === undefined ? "-" : `r${rate}`} ${since} ${state.prio.owners[g.id]?.agent ?? "backend"}${g.kind === "program" ? " [prog]" : ""} ${g.text ?? ""}`;
  }));

  // Only prepared taps wait on the owner once the prioritizer is in use; before that, every open item shows as it always did.
  section("WAITING ON YOU", Object.values(state.items)
    .filter((i) => (i.state === "queued" || i.state === "sent") && (!state.prio.used || i.class !== undefined))
    .map((i) => `${i.id} ${i.title ?? ""}${i.minutes !== undefined ? ` (${i.minutes}m)` : ""}`));

  // Decided for you: the backend took these under an owner rule. Never shown as the owner's answers.
  section("DECIDED FOR YOU", Object.values(state.items)
    .filter((i) => {
      const at = parseTs(i.decision?.ts);
      return i.state === "decided" && at !== null && nowMs - at <= 24 * 3_600_000;
    })
    .map((i) => `${i.id} ${i.decision?.choice ?? ""} ${i.title ?? ""}`)
    .concat(state.defaults.filter((x) => { const at = parseTs(x.ts); return at !== null && nowMs - at <= 24 * 3_600_000; }).map((x) => `default: ${x.choice}${x.why ? ` (${x.why})` : ""}`)));

  section("RUNNING", Object.values(state.runs).filter((r) => r.open).map((r) => {
    const t = parseTs(r.ts);
    return `${r.key} ${t === null ? "?" : Math.max(0, Math.floor((nowMs - t) / 60000))}m`;
  }));

  section("WAITING", Object.values(state.tasks).filter((t) => t.state === "waiting").map((t) => `${t.id} ${describeWait(t.wait)}`));

  section("HELD", Object.values(state.holds).map((h) => `${h.scope}${h.end ? ` until ${h.end}` : ""}`));

  // LATE: runs over budget, commands stuck, items unanswered for a day, backend silent.
  const late = new Set(["open-run", "pending-cmd", "old-item", "stale-backend", "unsent-item", "idle-with-work", "budget-cap", "no-outcome", "top-share", "owner-order", "lowered-under-alarm", "owner-tap", "program-unreadable", "wake-rate"]);
  section("LATE", anomalies.filter((a) => late.has(a.code)).map((a) => `${a.code} ${a.subject}`));

  const day = now.slice(0, 10);
  const today: string[] = [];
  for (const t of Object.values(state.tasks)) {
    if ((t.state === "done" || t.state === "failed") && t.ts.slice(0, 10) === day) today.push(`${t.state} ${t.id}`);
  }
  for (const g of Object.values(state.goals)) {
    if (g.state !== "open" && g.ts.slice(0, 10) === day) today.push(`goal ${g.state} ${g.id}`);
  }
  section("TODAY", today);

  return out.join("\n") + "\n";
}

// wakes(lines, state, facts, agents) -> the open reasons to wake an agent. Pure and read-only: it runs no command,
// calls no Paseo or network and writes nothing. A delivery module decides what to send; this only says what is open.
import { RE_GOAL, isObj, parseTs, waitParts } from "./events.ts";
import type { Obj } from "./events.ts";
import { describeWait, waitHolds } from "./check.ts";
import type { Facts } from "./check.ts";
import { alarmSet, nextDeadline } from "./alarms.ts";
import { fmtIso, goalOfTask, offsetMin } from "./priority.ts";
import { isHeld, isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";
import { sha256 } from "./seal.ts";

export type WakeMode = "off" | "shadow" | "deliver";
export type AgentStatus = "running" | "idle" | "error" | "closed" | "archived";
export type Agents = { [agent: string]: AgentStatus };
export type Parked = null | "run-limit" | "hold";
export type WakeReason = {
  key: string; kind: "cleared-wait" | "cmd" | "run-finished" | "seat-lost" | "deadline" | "alarm";
  to: string; // a role: leader, backend, backend:<goal>, leader:<name>, or "unrouted" (a command that names no goal)
  agent: string | null; // a Paseo agent id the core could name (the latest run's agent), else null
  fallback: boolean; // `agent` came from the latest run of the goal, since no owner is recorded
  subject: string; since: string | null; severity: "alarm" | "error" | "warn"; parked: Parked; reason: string;
};
export type WakeSet = { wakes: WakeReason[]; next_deadline: string | null };

export const AGENT_STATUSES = ["running", "idle", "error", "closed", "archived"];
const GONE = ["idle", "error", "closed", "archived"];

/** The first 12 hex of the sha256 of a line as stored: the same text gives the same key at any position or in any file. */
const lineHash = (lines: string[], n: number | undefined): string => sha256(n !== undefined && n >= 1 ? lines[n - 1] ?? "" : "").slice(0, 12);

export type Target = { to: string; agent: string | null; fallback: boolean; run: string | null; open: boolean };

/** Who is woken for a goal: its latest GoalOwnerSet role; else the role `backend:<goal>`, with the agent of the goal's latest TaskStarted (fallback) when there is one. A reason with no goal is the role `backend`. */
export function targeter(state: State) {
  const latest: { [goal: string]: { line: number; agent: string } } = Object.create(null);
  for (const r of Object.values(state.runs)) {
    if (r.line === undefined || typeof r.agent !== "string" || (r.runner !== undefined && r.runner !== "agent")) continue;
    const g = goalOfTask(state, r.task);
    if (g && (!latest[g] || r.line > latest[g].line)) latest[g] = { line: r.line, agent: r.agent };
  }
  const roleOf = (goal: string): string => state.prio.owners[goal]?.agent || `backend:${goal}`;
  // A role with an open seat run: its agent is the seat's (the latest such run).
  const seats: { [role: string]: { line: number; agent: string; run: string } } = Object.create(null);
  for (const [key, r] of Object.entries(state.runs)) {
    if (!r.open || !isSeat(r) || r.line === undefined || typeof r.agent !== "string") continue;
    const g = goalOfTask(state, r.task);
    if (!g) continue;
    const role = roleOf(g);
    if (!seats[role] || r.line > seats[role].line) seats[role] = { line: r.line, agent: r.agent, run: key };
  }
  return (goal: string | null): Target => {
    let tg: Target;
    if (goal) {
      const o = state.prio.owners[goal]?.agent;
      tg = o ? { to: o, agent: null, fallback: false, run: null, open: false } : { to: `backend:${goal}`, agent: latest[goal]?.agent ?? null, fallback: latest[goal] !== undefined, run: null, open: false };
    } else tg = { to: "backend", agent: null, fallback: false, run: null, open: false };
    const seat = seats[tg.to];
    return seat ? { to: tg.to, agent: seat.agent, fallback: false, run: seat.run, open: true } : tg;
  };
}

export type SeatRow = { goal: string; role: string; agent: string | null; run: string | null; status: "open" | "none"; source: "seat" | "owner" | "fallback" };

/** `ens seat`: one row per goal, read from the same targeter() the wakes use. `which` is a goal id or a role; null gives every goal. */
export function seats(state: State, which: string | null): SeatRow[] {
  const target = targeter(state);
  const rows: SeatRow[] = [];
  for (const goal of Object.keys(state.goals).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))) {
    if (!RE_GOAL.test(goal)) continue;
    const t = target(goal);
    if (which !== null && which !== goal && which !== t.to) continue;
    rows.push({ goal, role: t.to, agent: t.agent, run: t.run, status: t.open ? "open" : "none", source: t.open ? "seat" : t.fallback ? "fallback" : "owner" });
  }
  return rows;
}

/** Where a command goes: its goal, else a scope naming a goal or a task, else a task id; null when it names none. */
function cmdGoal(state: State, d: Obj): string | null {
  const scopeGoal = (s: unknown): string | null => {
    if (typeof s !== "string") return null;
    const m = /^(?:goal:)?(G\d+)$/.exec(s);
    if (m) return m[1];
    const t = /^task:(.+)$/.exec(s);
    return t ? goalOfTask(state, t[1]) : null;
  };
  if (typeof d.goal === "string" && RE_GOAL.test(d.goal)) return d.goal;
  return scopeGoal(d.scope) ?? (typeof d.task === "string" ? goalOfTask(state, d.task) : null);
}

const RANK = { alarm: 0, error: 1, warn: 2 };

export function wakes(lines: string[], state: State, facts: Facts, agents: Agents | null): WakeSet {
  const nowMs = parseTs(facts.now) ?? 0;
  const off = offsetMin(facts.now);
  const out: WakeReason[] = [];
  const target = targeter(state);
  const lineTs = (n: number | undefined): { ts: string; ms: number } | null => {
    if (n === undefined || n < 1) return null;
    try {
      const ts = (JSON.parse(lines[n - 1]) as Obj).ts;
      const ms = parseTs(ts);
      return ms === null ? null : { ts: ts as string, ms };
    } catch { return null; }
  };
  const push = (kind: WakeReason["kind"], subject: string, hashLine: number | undefined, tg: Target, since: string | null, severity: WakeReason["severity"], parked: Parked, reason: string) =>
    out.push({ key: `${kind}:${subject.replace(/\s+/g, "_")}:${lineHash(lines, hashLine)}`, kind, to: tg.to, agent: tg.agent, fallback: tg.fallback, subject, since, severity, parked, reason });

  // Roles that already have a run open (one open run per backend: a cleared wait of theirs waits for the run to end).
  const busy = new Map<string, Set<string>>(); // role -> tasks with an open run
  for (const r of Object.values(state.runs)) {
    if (!r.open || isSeat(r)) continue;
    const to = target(goalOfTask(state, r.task)).to;
    (busy.get(to) ?? busy.set(to, new Set()).get(to)!).add(r.task);
  }
  const heldNow = (scope: string) => { const h = state.holds[scope]; if (!h) return false; const e = parseTs(h.end); return e === null || nowMs < e; };

  // cleared-wait: a typed wait holds and the task is still waiting.
  for (const t of Object.values(state.tasks)) {
    if (t.state !== "waiting" || !waitHolds(t, state, facts)) continue;
    const goal = goalOfTask(state, t.id);
    const tg = target(goal);
    const mine = busy.get(tg.to);
    const parked: Parked = (goal && isHeld(state, goal, nowMs)) || heldNow(`task:${t.id}`) || heldNow(t.id) ? "hold" : mine && [...mine].some((x) => x !== t.id) ? "run-limit" : null;
    push("cleared-wait", t.id, t.waitLine, tg, holdsSince(t), "error", parked, `${t.id}'s wait ${describeWait(t.wait)} holds; start, re-wait or cancel it`);
  }

  /** When the wait began to hold: the latest of its leaves; null when a leaf has no ledger time (a pin or file wait). */
  function holdsSince(t: State["tasks"][string]): string | null {
    let best: { ts: string; ms: number } | null = null;
    let parts = waitParts(t.wait);
    if (parts.some((w) => isObj(w) && typeof w.item === "string")) parts = parts.filter((w) => !(isObj(w) && typeof w.owner === "string"));
    for (const w of parts) {
      let at: { ts: string; ms: number } | null = null;
      if (!isObj(w)) return null;
      if (typeof w.task === "string") at = lineTs(state.marks.taskDone[w.task]);
      else if (typeof w.item === "string" && typeof w.ledger === "string") { const c = facts.remote?.[w.ledger]?.items[w.item]?.closedTs; const ms = parseTs(c); at = ms === null ? null : { ts: c as string, ms }; }
      else if (typeof w.item === "string") at = lineTs(state.marks.itemClosed[w.item]);
      else if (typeof w.run === "string") at = lineTs(state.marks.runEnd[w.run]);
      else if (typeof w.sitting_step === "string") at = lineTs(state.marks.sittingStepDone[w.sitting_step]);
      else if (typeof w.at === "string") { const ms = parseTs(w.at); at = ms === null ? null : { ts: w.at, ms }; }
      else if (isObj(w.note)) {
        const want = Object.entries(w.note);
        const n = state.marks.notes.find((x) => x.line > t.waitLine && want.every(([k, v]) => Object.hasOwn(x.d, k) && JSON.stringify(x.d[k]) === JSON.stringify(v)));
        at = lineTs(n?.line);
      }
      if (!at) return null; // pin and file waits: the module's first sighting is the time
      if (!best || at.ms > best.ms) best = at;
    }
    return best?.ts ?? null;
  }

  // cmd: a command with no CmdDone or CmdRefused yet.
  for (const c of state.commands) {
    if (!c.pending) continue;
    const g = cmdGoal(state, c.d);
    const tg: Target = g ? target(g) : { to: "unrouted", agent: null, fallback: false, run: null, open: false };
    push("cmd", `${c.ev}@${c.ts}`, c.line, tg, c.ts, "error", null, `${c.ev} from ${c.ts} is pending; settle it with CmdDone or CmdRefused`);
  }

  // run-finished: an open run whose agent the caller reports as no longer running.
  if (agents) {
    for (const r of Object.values(state.runs)) {
      if (!r.open || r.line === undefined || typeof r.agent !== "string") continue;
      const st = agents[r.agent];
      if (isSeat(r)) { // seat-lost: only archived or error; idle and closed are normal for a seat
        if (st !== "archived" && st !== "error") continue;
        const g = goalOfTask(state, r.task);
        const role = g ? target(g).to : "backend";
        push("seat-lost", `${r.task}/${r.run}`, r.line, { to: "leader", agent: null, fallback: false }, facts.now, "error", null,
          `seat ${r.task}/${r.run} (role ${role}): agent ${r.agent} is ${st}; start a new agent with the same ens.role and ens.state labels. It writes RunLost for ${r.run}, then TaskStarted ${nextRun(r.run)}`);
        continue;
      }
      if (st === undefined || !GONE.includes(st)) continue;
      push("run-finished", r.key, r.line, target(goalOfTask(state, r.task)), facts.now, "error", null, `run ${r.key}: its agent is ${st} and the run has no end line; record RunEnded, RunLost or RunError`);
    }
  }

  // deadline: a hold whose end passed and that nobody ended.
  for (const h of Object.values(state.holds)) {
    const end = parseTs(h.end);
    if (end === null || nowMs < end) continue;
    const reason = `hold on ${h.scope} ended at ${h.end}; record HoldEnded or set a new hold`;
    if (h.scope === "all") {
      push("deadline", "all", h.line, target(null), h.end as string, "warn", null, reason);
      push("deadline", "all/leader", h.line, { to: "leader", agent: null, fallback: false }, h.end as string, "warn", null, reason);
      continue;
    }
    const m = /^(?:goal:)?(G\d+)$/.exec(h.scope);
    const t = /^task:(.+)$/.exec(h.scope);
    push("deadline", h.scope, h.line, target(m ? m[1] : t ? goalOfTask(state, t[1]) : null), h.end as string, "warn", null, reason);
  }

  // alarm: the latest wake due for the leader on each open prioritizer alarm.
  if (state.prio.used && facts.prioritizer !== "off") {
    let set: ReturnType<typeof alarmSet> | null = null;
    try { set = alarmSet(state, facts.now, { tauHours: facts.tauHours, tree: facts.tree, remote: facts.remote, prioritizer: facts.prioritizer }); } catch { /* a failed alarm read opens nothing */ }
    for (const a of set?.alarms ?? []) {
      let w: { ms: number; at: string } | null = null;
      for (const x of a.wakes) if (x.who === "leader" && x.ms <= nowMs && (!w || x.ms > w.ms)) w = x;
      if (!w) continue;
      const subject = a.subject.replace(/\s+/g, "_");
      out.push({ key: `alarm:${a.code}:${subject}:${w.at}`, kind: "alarm", to: "leader", agent: null, fallback: false, subject: `${a.code}:${subject}`, since: w.at, severity: "alarm", parked: null, reason: a.detail.replace(/\s+/g, " ").trim() });
    }
  }

  out.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.since === null ? 1 : 0) - (b.since === null ? 1 : 0) || (parseTs(a.since) ?? 0) - (parseTs(b.since) ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { wakes: out, next_deadline: nextClock(state, facts, nowMs, off) };
}

/** `r3` -> `r4`; any other shape is returned with a `+1` hint. */
function nextRun(run: string): string {
  const m = /^r(\d+)$/.exec(run);
  return m ? `r${Number(m[1]) + 1}` : `${run}+1`;
}

/** The earliest future time a clock-only reason can open: an `at` wait, a hold end, or what `next-deadline` already reports. */
function nextClock(state: State, facts: Facts, nowMs: number, off: number): string | null {
  let best: number | null = null;
  const see = (ms: number | null) => { if (ms !== null && ms > nowMs && (best === null || ms < best)) best = ms; };
  for (const t of Object.values(state.tasks)) if (t.state === "waiting") for (const w of waitParts(t.wait)) if (isObj(w) && typeof w.at === "string") see(parseTs(w.at));
  for (const h of Object.values(state.holds)) see(parseTs(h.end));
  try { see(parseTs(nextDeadline(state, facts.now, { tauHours: facts.tauHours, tree: facts.tree, remote: facts.remote, prioritizer: facts.prioritizer }).at)); } catch { /* none */ }
  return best === null ? null : fmtIso(best, off);
}
